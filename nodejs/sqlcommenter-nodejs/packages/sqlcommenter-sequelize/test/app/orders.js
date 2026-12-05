"use strict";

// App code for the Postgres tests. Each query sits on a line marked `site:`.

const { Op } = require("sequelize");

async function listOrders({ Order }) {
    const orders = await Order.findAll({ where: { total: { [Op.gt]: 0 } } }); // site: listOrders
    return orders;
}

async function orderTotalAfterWait({ Order }) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    const sum = await Order.sum("total"); // site: orderTotalAfterWait
    return sum;
}

async function placeOrder({ sequelize, Order }, customerId) {
    await sequelize.transaction(async (transaction) => { // site: placeOrderBegin
        await Order.create({ customerId, total: 5 }, { transaction }); // site: placeOrder
    });
}

// The app holds the transaction and ends it itself.
async function placeOrderManually({ sequelize, Order }, customerId) {
    const transaction = await sequelize.transaction();
    try {
        await Order.create({ customerId, total: 6 }, { transaction }); // site: placeOrderManually
        await transaction.commit(); // site: commitOrder
    } catch (err) {
        await transaction.rollback();
        throw err;
    }
}

// A transaction inside a transaction is a savepoint.
async function placeOrderWithSavepoint({ sequelize, Order }, customerId) {
    await sequelize.transaction(async (outer) => {
        await sequelize.transaction({ transaction: outer }, async (transaction) => {
            await Order.create({ customerId, total: 7 }, { transaction }); // site: placeOrderWithSavepoint
        });
    });
}

// The callback is written in one function and passed to another, which opens the transaction.
function orderWriter({ Order }, customerId) {
    return async (transaction) => {
        await Order.create({ customerId, total: 8 }, { transaction }); // site: orderWriter
    };
}

async function placeOrderWith({ sequelize }, write) {
    await sequelize.transaction(write);
}

// The N+1 case: the getter loads the customer only when called.
async function customerOf(order) {
    const customer = await order.getCustomer(); // site: customerOf
    return customer;
}

async function countLargeOrders({ sequelize }, over) {
    const [row] = await sequelize.query("SELECT count(*) AS n FROM sqlc_seq_orders WHERE total > ?;", { replacements: [over], plain: false, type: "SELECT" }); // site: countLargeOrders
    return row.n;
}

// The statement already ends in a comment, so it is sent as written.
async function countOrdersForReport({ sequelize }) {
    const [row] = await sequelize.query("SELECT count(*) AS n FROM sqlc_seq_orders /* report */", { type: "SELECT" });
    return row.n;
}

module.exports = {
    listOrders,
    orderTotalAfterWait,
    placeOrder,
    placeOrderManually,
    placeOrderWithSavepoint,
    orderWriter,
    placeOrderWith,
    customerOf,
    countLargeOrders,
    countOrdersForReport,
};
