"""Lazy-loaded relations (the N+1 case): each load names the app line that touched the relation.

Needs SQLCOMMENTER_PG as in test_postgres.py.
"""
import asyncio
import os
import uuid

import peewee
import pytest

from query_doctor_sqlcommenter_peewee import instrument

from .test_postgres import (  # noqa: F401
    DRIVERS,
    PEEWEE_4,
    PG,
    connect_params,
    database,
    fresh_pg_stat_statements,
    qualname,
    site,
    stored_tags,
)

pytestmark = pytest.mark.skipif(not PG, reason="SQLCOMMENTER_PG is not set")
HERE = os.path.abspath(__file__)


def models(db=None):
    suffix = uuid.uuid4().hex[:12]

    class Customer(peewee.Model):
        name = peewee.TextField()

        class Meta:
            database = db
            table_name = f"customer_{suffix}"

    class Order(peewee.Model):
        customer = peewee.ForeignKeyField(Customer, backref="orders")

        class Meta:
            database = db
            table_name = f"order_{suffix}"

    return Customer, Order


@pytest.fixture(params=DRIVERS)
def shop(request):
    """Two customers with one order each, on fresh tables."""
    db = database(request.param)
    Customer, Order = models(db)
    db.create_tables([Customer, Order])
    for name in ("c1", "c2"):
        Order.create(customer=Customer.create(name=name))
    yield Customer, Order
    db.drop_tables([Order, Customer])
    db.close()


def loaded(Model):
    return stored_tags(f'%FROM "{Model._meta.table_name}" AS "t1" WHERE%')


def test_each_lazy_load_in_a_loop_names_the_line_that_touched_the_relation(shop):
    Customer, Order = shop
    names = []
    for order in Order.select().order_by(Order.id):
        names.append(order.customer.name)  # site: loop-load
    assert names == ["c1", "c2"]
    # Both loads send the same text, which pg_stat_statements stores once.
    tags = loaded(Customer)
    assert tags["file"] == site(HERE, "loop-load", "order.customer")
    assert tags["func_name"] == qualname(test_each_lazy_load_in_a_loop_names_the_line_that_touched_the_relation)


def test_a_lazy_load_in_a_comprehension_is_named_after_the_function_holding_it(shop):
    Customer, Order = shop
    orders = list(Order.select().order_by(Order.id))
    names = [order.customer.name for order in orders]  # site: comprehension-load
    assert names == ["c1", "c2"]
    tags = loaded(Customer)
    assert tags["file"] == site(HERE, "comprehension-load", "order.customer")
    assert tags["func_name"] == qualname(
        test_a_lazy_load_in_a_comprehension_is_named_after_the_function_holding_it
    )


def test_a_back_reference_names_the_line_that_iterated_it(shop):
    Customer, Order = shop
    customer = Customer.get(Customer.name == "c1")
    assert len([o.id for o in customer.orders]) == 1  # site: backref-load
    tags = loaded(Order)
    assert tags["file"] == site(HERE, "backref-load", "customer.orders")
    assert tags["func_name"] == qualname(test_a_back_reference_names_the_line_that_iterated_it)


@pytest.mark.skipif(not PEEWEE_4, reason="playhouse.pwasyncio arrived in Peewee 4")
def test_an_awaited_lazy_load_names_the_awaiting_line():
    pytest.importorskip("asyncpg")
    from playhouse.pwasyncio import AsyncModelMixin, AsyncPostgresqlDatabase

    name, params = connect_params()
    Customer, Order = models()

    class AsyncOrder(AsyncModelMixin, Order):
        class Meta:
            table_name = Order._meta.table_name

    async def customer_name(db):
        order = await db.get(AsyncOrder.select())
        customer = await order.afetch(AsyncOrder.customer)  # site: afetch
        return customer.name

    async def main():
        # Built inside the loop: on Python 3.9 its asyncio.Lock binds to the current loop.
        db = instrument(AsyncPostgresqlDatabase(name, **params))
        for model in (Customer, Order, AsyncOrder):
            model.bind(db)
        async with db:
            await db.acreate_tables([Customer, Order])
            try:
                await db.run(lambda: Order.create(customer=Customer.create(name="c1")))
                return await customer_name(db)
            finally:
                await db.adrop_tables([Order, Customer])
                await db.close_pool()

    assert asyncio.run(main()) == "c1"
    tags = loaded(Customer)
    assert tags["file"] == site(HERE, "afetch", "await order.afetch")
    assert tags["func_name"] == qualname(customer_name)
