# frozen_string_literal: true

Rails.application.routes.draw do
  get "/posts/:id", to: "posts#show"
  patch "/posts/:id", to: "posts#update"
  # A second route to the same action, so one call site is reached from two routes.
  get "/authors/:author_id/posts/:id", to: "posts#show"
  get "/authors/:author_id/titles", to: "posts#titles"

  namespace :admin do
    get "/posts/:id", to: "posts#show"
  end
  mount Blog::Engine, at: "/blog"
  mount Blog::Engine, at: "/:locale/journal", as: "journal", constraints: { locale: /en|fr/ }
  # A Rack app, not a controller: Rails records no controller for it.
  mount ->(_env) { [200, {}, [ActiveRecord::Base.connection.select_value("SELECT current_database() AS mounted_rack_app")]] }, at: "/rack"
  get "/404", to: "errors#show"
  scope "/:locale", constraints: { locale: /en|fr/ } do
    get "/posts/:id", to: "posts#show"
  end
end
