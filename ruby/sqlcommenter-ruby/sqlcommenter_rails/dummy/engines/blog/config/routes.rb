# frozen_string_literal: true

Blog::Engine.routes.draw do
  get "/posts/:id", to: "posts#show"
end
