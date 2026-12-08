"""Lazy-loaded relations (the N+1 case): each load names the app line that touched the relation.

Needs SQLCOMMENTER_PG as in test_postgres.py.
"""
import asyncio
import os
import uuid
from typing import List

import pytest
import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncAttrs, AsyncSession, create_async_engine
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column, relationship

from query_doctor_sqlcommenter_sqlalchemy import instrument

from .test_postgres import PG, fresh_pg_stat_statements, qualname, site, stored_tags  # noqa: F401

pytestmark = pytest.mark.skipif(not PG, reason="SQLCOMMENTER_PG is not set")
HERE = os.path.abspath(__file__)


@pytest.fixture
def shop():
    """Two customers with one order each, lazily related both ways, on fresh tables."""
    suffix = uuid.uuid4().hex[:12]

    class Base(AsyncAttrs, DeclarativeBase):
        pass

    class Customer(Base):
        __tablename__ = f"customer_{suffix}"
        id: Mapped[int] = mapped_column(primary_key=True)
        name: Mapped[str]
        orders: Mapped[List["Order"]] = relationship(back_populates="customer", lazy="select")

    class Order(Base):
        __tablename__ = f"order_{suffix}"
        id: Mapped[int] = mapped_column(primary_key=True)
        customer_id: Mapped[int] = mapped_column(sa.ForeignKey(Customer.id))
        customer: Mapped[Customer] = relationship(back_populates="orders", lazy="select")

    engine = instrument(sa.create_engine(f"postgresql+psycopg://{PG}"))
    Base.metadata.create_all(engine)
    with Session(engine) as session:
        session.add_all([Order(id=i, customer=Customer(id=i, name=f"c{i}")) for i in (1, 2)])
        session.commit()
    yield engine, Customer, Order
    Base.metadata.drop_all(engine)
    engine.dispose()


def test_each_lazy_load_in_a_loop_names_the_line_that_touched_the_relation(shop):
    engine, Customer, Order = shop
    names = []
    with Session(engine) as session:
        for order in session.scalars(sa.select(Order).order_by(Order.id)):
            names.append(order.customer.name)  # site: loop-load
    assert names == ["c1", "c2"]
    # Both loads send the same text, which pg_stat_statements stores once.
    tags = stored_tags(f"FROM {Customer.__tablename__}")
    assert tags["file"] == site(HERE, "loop-load", "order.customer")
    assert tags["func_name"] == qualname(test_each_lazy_load_in_a_loop_names_the_line_that_touched_the_relation)


def test_a_lazy_load_in_a_comprehension_is_named_after_the_function_holding_it(shop):
    engine, Customer, Order = shop
    with Session(engine) as session:
        orders = session.scalars(sa.select(Order).order_by(Order.id)).all()
        names = [order.customer.name for order in orders]  # site: comprehension-load
    assert names == ["c1", "c2"]
    tags = stored_tags(f"FROM {Customer.__tablename__}")
    assert tags["file"] == site(HERE, "comprehension-load", "order.customer")
    assert tags["func_name"] == qualname(
        test_a_lazy_load_in_a_comprehension_is_named_after_the_function_holding_it
    )


def test_a_lazy_collection_names_the_line_that_touched_it(shop):
    engine, Customer, Order = shop
    with Session(engine) as session:
        customer = session.get(Customer, 1)
        assert [o.id for o in customer.orders] == [1]  # site: collection-load
    tags = stored_tags(f"FROM {Order.__tablename__}")
    assert tags["file"] == site(HERE, "collection-load", "customer.orders")
    assert tags["func_name"] == qualname(test_a_lazy_collection_names_the_line_that_touched_it)


def test_an_awaited_lazy_load_names_the_awaiting_line(shop):
    _, Customer, Order = shop

    async def customer_name(session):
        order = await session.get(Order, 1)
        customer = await order.awaitable_attrs.customer  # site: awaitable-load
        return customer.name

    async def main():
        engine = instrument(create_async_engine(f"postgresql+asyncpg://{PG}"))
        async with AsyncSession(engine) as session:
            name = await customer_name(session)
        await engine.dispose()
        return name

    assert asyncio.run(main()) == "c1"
    tags = stored_tags(f"FROM {Customer.__tablename__}")
    assert tags["file"] == site(HERE, "awaitable-load", "await order.awaitable_attrs")
    assert tags["func_name"] == qualname(customer_name)
