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
    await knex.transaction(async (trx) => { // site: placeOrderBegin
        await trx("sqlc_knex_orders").insert({ customer_id: customerId, total: 5 }); // site: placeOrder
    });
}

// The app holds the transaction and ends it itself.
async function placeOrderManually(knex, customerId) {
    const trx = await knex.transaction();
    try {
        await trx("sqlc_knex_orders").insert({ customer_id: customerId, total: 6 }); // site: placeOrderManually
        await trx.commit(); // site: commitOrder
    } catch (err) {
        await trx.rollback();
        throw err;
    }
}

// A transaction inside a transaction is a savepoint.
async function placeOrderWithSavepoint(knex, customerId) {
    await knex.transaction(async (trx) => {
        await trx.transaction(async (savepoint) => {
            await savepoint("sqlc_knex_orders").insert({ customer_id: customerId, total: 7 }); // site: placeOrderWithSavepoint
        });
    });
}

// The callback is written in one function and passed to another, which opens the transaction.
function orderWriter(customerId) {
    return async (trx) => {
        await trx("sqlc_knex_orders").insert({ customer_id: customerId, total: 8 }); // site: orderWriter
    };
}

async function placeOrderWith(knex, write) {
    await knex.transaction(write);
}

async function countLargeOrders(knex, over) {
    const { rows } = await knex.raw("SELECT count(*) AS n FROM sqlc_knex_orders WHERE total > ?", [over]); // site: countLargeOrders
    return rows[0].n;
}

async function countOrders(knex) {
    const { rows } = await knex.raw("SELECT count(*) AS n FROM sqlc_knex_orders;"); // site: countOrders
    return rows[0].n;
}

// The statement already ends in a comment, so it is sent as written.
async function countOrdersForReport(knex) {
    const { rows } = await knex.raw("SELECT count(*) AS n FROM sqlc_knex_orders /* report */");
    return rows[0].n;
}

module.exports = {
    listOrders,
    orderTotalAfterWait,
    placeOrder,
    placeOrderManually,
    placeOrderWithSavepoint,
    orderWriter,
    placeOrderWith,
    countLargeOrders,
    countOrders,
    countOrdersForReport,
};
