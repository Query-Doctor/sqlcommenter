"use strict";

// App code for the Postgres tests. Each query sits on a line marked `site:`.

async function findCustomer(knex, id) {
    const customer = await knex("sqlc_knex_customers").where({ id }).first(); // site: findCustomer
    return customer;
}

module.exports = { findCustomer };
