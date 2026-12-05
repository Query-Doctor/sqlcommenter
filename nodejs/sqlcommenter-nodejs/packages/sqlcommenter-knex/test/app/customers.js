"use strict";

// App code for the Postgres tests. Each query sits on a line marked `site:`.

async function findCustomer(knex, id) {
    const customer = await knex("sqlc_knex_customers").where({ id }).first(); // site: findCustomer
    return customer;
}

// Sends the same SQL as findCustomer, from a second call site.
async function customerExists(knex, id) {
    const customer = await knex("sqlc_knex_customers").where({ id }).first(); // site: customerExists
    return Boolean(customer);
}

module.exports = { findCustomer, customerExists };
