//! App code that reads and writes orders.

use futures_util::TryStreamExt;
use sea_orm::{
    ColumnTrait, ConnectionTrait, DatabaseConnection, DbBackend, DbErr, EntityTrait, ModelTrait,
    PaginatorTrait, QueryFilter, QueryOrder, Statement, TransactionTrait,
};
use sqlcommenter_sea_orm::tag;

use crate::entities::{order, user};

pub async fn orders_of(db: &DatabaseConnection, user: &user::Model) -> Result<Vec<i32>, DbErr> {
    let orders = user.find_related(order::Entity).all(tag!(db)).await?;
    Ok(orders.into_iter().map(|o| o.id).collect())
}

pub async fn big_orders(db: &DatabaseConnection, min: i32) -> Result<Vec<i32>, DbErr> {
    let orders = order::Entity::find()
        .filter(order::Column::Total.gte(min))
        .order_by_asc(order::Column::Id)
        .all(tag!(db))
        .await?;
    Ok(orders.into_iter().map(|o| o.id).collect())
}

/// A raw statement that ends in `;`: the comment goes before it.
pub async fn total_spent(db: &DatabaseConnection, user_id: i32) -> Result<i32, DbErr> {
    let stmt = Statement::from_sql_and_values(
        DbBackend::Postgres,
        "select coalesce(sum(total), 0)::int4 as spent from orders where user_id = $1;",
        [user_id.into()],
    );
    let row = tag!(db).query_one_raw(stmt).await?.expect("one row");
    row.try_get("", "spent")
}

/// Runs its query from a spawned task, inside an `async move` block.
pub async fn count_orders_in_background(db: &DatabaseConnection) -> Result<u64, DbErr> {
    let db = db.clone();
    tokio::spawn(async move { order::Entity::find().count(tag!(&db)).await })
        .await
        .expect("task panicked")
}

/// A stream borrows the connection past the statement that opens it, so the tagged
/// connection is bound first.
pub async fn stream_largest(db: &DatabaseConnection) -> Result<Vec<i32>, DbErr> {
    let db = tag!(db);
    let stream = order::Entity::find()
        .order_by_desc(order::Column::Total)
        .stream(db)
        .await?;
    let orders: Vec<order::Model> = stream.try_collect().await?;
    Ok(orders.into_iter().map(|o| o.total).collect())
}

pub struct OrderRepo;

impl OrderRepo {
    /// A transaction begun through `tag!`: the first statement carries the begin site, the
    /// second its own `tag!`.
    pub async fn refund_largest(&self, db: &DatabaseConnection, user_id: i32) -> Result<(), DbErr> {
        tag!(db)
            .transaction::<_, (), DbErr>(|txn| {
                Box::pin(async move {
                    let largest = order::Entity::find()
                        .filter(order::Column::UserId.eq(user_id))
                        .order_by_desc(order::Column::Total)
                        .one(txn)
                        .await?;
                    if let Some(largest) = largest {
                        order::Entity::delete_by_id(largest.id)
                            .exec(tag!(txn))
                            .await?;
                    }
                    Ok(())
                })
            })
            .await
            .map_err(|e| DbErr::Custom(e.to_string()))
    }
}

/// Already ends with a comment, so `tag!` must send it unchanged.
pub async fn answer_with_own_comment(db: &DatabaseConnection) -> Result<i32, DbErr> {
    let stmt = Statement::from_string(DbBackend::Postgres, "select 42 as answer /*app='acme'*/");
    let row = tag!(db).query_one_raw(stmt).await?.expect("one row");
    row.try_get("", "answer")
}
