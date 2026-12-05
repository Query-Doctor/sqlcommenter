# frozen_string_literal: true

# Each method issues one statement from a known line; the tests assert that line.
class Report
  def self.titled(title)
    Post.where(title: title).to_a
  end

  def self.title_of(id)
    Post.find(id).title
  end

  def self.author_name(post)
    post.author.name
  end

  def self.raw_count
    ActiveRecord::Base.connection.select_value("SELECT count(*) AS raw_count FROM posts;")
  end

  def self.already_commented
    ActiveRecord::Base.connection.select_value("SELECT 1 AS already_commented /* mine */")
  end

  # Two call sites that build the same SQL.
  def self.posts_by(author_id)
    Post.where(author_id: author_id).to_a
  end

  def self.posts_for_digest(author_id)
    Post.where(author_id: author_id).to_a
  end

  # The writes go to comments, so the posts the other tests read stay as they are.
  def self.comment_in_transaction(post_id)
    ActiveRecord::Base.transaction do
      Comment.create!(post_id: post_id, body: "in a transaction block")
    end
  end

  # Active Record's begin and commit without a block: the transaction manager's own calls, which
  # Rails' transactional tests use.
  def self.comment_between_begin_and_commit(post_id)
    connection = ActiveRecord::Base.connection
    connection.begin_transaction
    Comment.create!(post_id: post_id, body: "between begin and commit")
    connection.commit_transaction
  end

  # The outer write comes first: Active Record opens no savepoint in a transaction that has sent
  # nothing yet.
  def self.comment_in_savepoint(post_id)
    Comment.transaction do
      Comment.create!(post_id: post_id, body: "before the savepoint")
      Comment.transaction(requires_new: true) do
        Comment.create!(post_id: post_id, body: "in a savepoint")
      end
    end
  end

  def self.count_on_a_thread
    Thread.new { Post.where(author_id: 2).count }.value
  end

  # Active Record runs the query on a thread of its own pool.
  def self.titles_later(author_id)
    Post.where(author_id: author_id).select(:title).load_async
  end

  def self.count_later(author_id)
    Post.where(author_id: author_id).async_count
  end
end
