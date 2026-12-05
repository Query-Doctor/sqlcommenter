"use strict";

// App code for the Postgres tests. Each query sits on a line marked `site:`.

async function findCustomer({ Customer }, id) {
    const customer = await Customer.findByPk(id); // site: findCustomer
    return customer;
}

// Sends the same SQL as findCustomer, from a second call site.
async function customerExists({ Customer }, id) {
    const customer = await Customer.findByPk(id); // site: customerExists
    return Boolean(customer);
}

module.exports = { findCustomer, customerExists };
