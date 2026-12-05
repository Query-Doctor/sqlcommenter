//! App code that writes in transactions: sea-orm's callback form, begin and commit by hand
//! with a savepoint, and a transaction begun through `tag!` and passed to another function.

use sea_orm::sea_query::Expr;
use sea_orm::{
    ActiveModelTrait, ActiveValue::Set, ColumnTrait, ConnectionTrait, DatabaseConnection, DbErr,
    EntityTrait, PaginatorTrait, QueryFilter, TransactionSession, TransactionTrait,
};
use sqlcommenter_sea_orm::tag;

use crate::entities::{order, user};

/// The callback form, begun untagged, with each statement tagged where it is sent and one sent
/// after an await.
pub async fn place_order(db: &DatabaseConnection, user_id: i32, total: i32) -> Result<u64, DbErr> {
    db.transaction::<_, u64, DbErr>(|txn| {
        Box::pin(async move {
            order::ActiveModel {
                user_id: Set(user_id),
                total: Set(total),
                ..Default::default()
            }
            .insert(tag!(txn))
            .await?;
            tokio::task::yield_now().await;
            order::Entity::find()
                .filter(order::Column::UserId.eq(user_id))
                .count(tag!(txn))
                .await
        })
    })
    .await
    .map_err(|e| DbErr::Custom(e.to_string()))
}

/// Begin and commit by hand, with a savepoint: `begin()` on an open transaction.
pub async fn split_order(db: &DatabaseConnection, id: i32) -> Result<(), DbErr> {
    let txn = db.begin().await?;
    order::Entity::update_many()
        .col_expr(order::Column::Total, Expr::value(1))
        .filter(order::Column::Id.eq(id))
        .exec(tag!(&txn))
        .await?;
    let savepoint = txn.begin().await?;
    order::Entity::delete_many()
        .filter(order::Column::Total.lt(0))
        .exec(tag!(&savepoint))
        .await?;
    savepoint.commit().await?;
    txn.commit().await
}

/// A transaction begun through `tag!`, passed to another function and nested, with no `tag!`
/// at the statements: each carries the begin site. A limit; see the README.
pub async fn close_account(db: &DatabaseConnection, user_id: i32) -> Result<(), DbErr> {
    let txn = tag!(db).begin().await?;
    delete_orders(&txn, user_id).await?;
    let savepoint = txn.begin().await?;
    user::Entity::delete_by_id(user_id).exec(&savepoint).await?;
    savepoint.commit().await?;
    txn.commit().await
}

async fn delete_orders(txn: &impl ConnectionTrait, user_id: i32) -> Result<(), DbErr> {
    order::Entity::delete_many()
        .filter(order::Column::UserId.eq(user_id))
        .exec(txn)
        .await?;
    Ok(())
}
