"use strict";

// App code for the Postgres tests. Each query sits on a line marked `site:`.

async function listOrders(knex) {
    const rows = await knex("sqlc_knex_orders").select("id", "total").where("total", ">", 0); // site: listOrders
    return rows;
}

async function orderTotalAfterWait(knex) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    const [row] = await knex("sqlc_knex_orders").sum({ sum: "total" }); // site: orderTotalAfterWait
    return row.sum;
}

async function placeOrder(knex, customerId) {
    await knex.transaction(async (trx) => {
        await trx("sqlc_knex_orders").insert({ customer_id: customerId, total: 5 }); // site: placeOrder
    });
}

async function countLargeOrders(knex, over) {
    const { rows } = await knex.raw("SELECT count(*) AS n FROM sqlc_knex_orders WHERE total > ?", [over]); // site: countLargeOrders
    return rows[0].n;
}

module.exports = { listOrders, orderTotalAfterWait, placeOrder, countLargeOrders };
