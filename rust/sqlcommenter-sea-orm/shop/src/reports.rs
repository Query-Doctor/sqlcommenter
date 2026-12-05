//! App code: related rows loaded in a loop (the N+1 shape) and with sea-orm's loaders, and a
//! second call site that sends the same SQL as `users::find_user`.
//!
//! sea-orm loads nothing lazily: a relation is read only by an explicit `find_related` or
//! loader call, which is where `tag!` goes.

use sea_orm::{DatabaseConnection, DbErr, EntityTrait, LoaderTrait, ModelTrait, QueryOrder};
use sqlcommenter_sea_orm::tag;

use crate::entities::{order, user};

/// One query per user for their orders: the N+1 shape.
pub async fn order_counts(db: &DatabaseConnection) -> Result<Vec<usize>, DbErr> {
    let users = user::Entity::find()
        .order_by_asc(user::Column::Id)
        .all(tag!(db))
        .await?;
    let mut counts = Vec::new();
    for user in &users {
        counts.push(user.find_related(order::Entity).all(tag!(db)).await?.len());
    }
    Ok(counts)
}

/// Every user's orders in one query, with the has-many loader.
pub async fn orders_per_user(db: &DatabaseConnection) -> Result<Vec<usize>, DbErr> {
    let users = user::Entity::find()
        .order_by_asc(user::Column::Id)
        .all(tag!(db))
        .await?;
    let orders = users.load_many(order::Entity, tag!(db)).await?;
    Ok(orders.iter().map(Vec::len).collect())
}

/// Every order's owner in one query, with the belongs-to loader.
pub async fn order_owners(db: &DatabaseConnection) -> Result<Vec<String>, DbErr> {
    let orders = order::Entity::find()
        .order_by_asc(order::Column::Id)
        .all(tag!(db))
        .await?;
    let owners = orders.load_one(user::Entity, tag!(db)).await?;
    Ok(owners.into_iter().flatten().map(|u| u.name).collect())
}

/// The same SQL as `users::find_user`, from another call site.
pub async fn find_customer(db: &DatabaseConnection, id: i32) -> Result<Option<user::Model>, DbErr> {
    user::Entity::find_by_id(id).one(tag!(db)).await
}

pub async fn count_named_users(db: &DatabaseConnection) -> Result<u64, DbErr> {
    use sea_orm::{ColumnTrait, PaginatorTrait, QueryFilter};
    user::Entity::find()
        .filter(user::Column::Name.is_not_null())
        .count(tag!(db))
        .await
}
