# frozen_string_literal: true

# A path made of the characters URL encoders disagree on.
Post.where(title: "odd").to_a
