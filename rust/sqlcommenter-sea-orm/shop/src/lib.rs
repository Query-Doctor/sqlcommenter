//! A small app whose queries the integration test runs against Postgres. Its files are
//! outside `tests/`, so the analyzer reads their statements as app code.

pub mod checkout;
pub mod entities;
pub mod orders;
pub mod reports;
pub mod users;
