"use strict";

// App code for the Postgres tests. Each query sits on a line marked `site:`.

async function findCustomer({ Customer }, id) {
    const customer = await Customer.findByPk(id); // site: findCustomer
    return customer;
}

module.exports = { findCustomer };
