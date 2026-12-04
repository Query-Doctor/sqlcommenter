"use strict";

const { DataTypes } = require("sequelize");

function defineModels(sequelize) {
    const Customer = sequelize.define("Customer", { name: DataTypes.TEXT }, { tableName: "sqlc_seq_customers" });
    const Order = sequelize.define("Order", { total: DataTypes.INTEGER }, { tableName: "sqlc_seq_orders" });
    Order.belongsTo(Customer, { foreignKey: "customerId", as: "customer" });
    Customer.hasMany(Order, { foreignKey: "customerId", as: "orders" });
    return { Customer, Order };
}

module.exports = { defineModels };
