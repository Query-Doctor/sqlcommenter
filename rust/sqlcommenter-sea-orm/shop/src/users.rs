//! App code that reads and writes users.

use sea_orm::{
    ActiveValue::Set, DatabaseConnection, DbErr, EntityTrait, QueryOrder, TransactionTrait,
};
use sqlcommenter_sea_orm::tag;

use crate::entities::{order, user};

pub async fn find_user(db: &DatabaseConnection, id: i32) -> Result<Option<user::Model>, DbErr> {
    user::Entity::find_by_id(id).one(tag!(db)).await
}

pub async fn create_user(
    db: &DatabaseConnection,
    id: i32,
    name: &str,
) -> Result<user::Model, DbErr> {
    let user = user::ActiveModel {
        id: Set(id),
        name: Set(name.to_owned()),
    };
    sea_orm::ActiveModelTrait::insert(user, tag!(db)).await
}

/// Saves a user and their first order in one call: sea-orm opens the transaction itself.
pub async fn signup(db: &DatabaseConnection, name: &str, total: i32) -> Result<i32, DbErr> {
    let user = user::ActiveModel::builder()
        .set_name(name)
        .add_order(order::ActiveModel::builder().set_total(total))
        .save(tag!(db))
        .await?;
    Ok(*user.id.as_ref())
}

pub async fn users_with_orders(
    db: &DatabaseConnection,
) -> Result<Vec<(user::Model, Vec<order::Model>)>, DbErr> {
    user::Entity::find()
        .find_with_related(order::Entity)
        .order_by_asc(user::Column::Id)
        .all(tag!(db))
        .await
}

/// A transaction begun untagged, with each statement tagged where it is sent.
pub async fn rename_user(db: &DatabaseConnection, id: i32, name: &str) -> Result<(), DbErr> {
    let txn = db.begin().await?;
    user::Entity::update(user::ActiveModel {
        id: Set(id),
        name: Set(name.to_owned()),
    })
    .exec(tag!(&txn))
    .await?;
    txn.commit().await
}
