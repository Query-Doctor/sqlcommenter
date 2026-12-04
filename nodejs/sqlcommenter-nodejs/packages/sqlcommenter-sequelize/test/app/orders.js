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
    await sequelize.transaction(async (transaction) => {
        await Order.create({ customerId, total: 5 }, { transaction }); // site: placeOrder
    });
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

module.exports = { listOrders, orderTotalAfterWait, placeOrder, customerOf, countLargeOrders };
