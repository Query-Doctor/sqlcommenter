# frozen_string_literal: true

# The app's error pages, which the routes render as config.exceptions_app.
class ErrorsController < ApplicationController
  def show
    render plain: ActiveRecord::Base.connection.select_value("SELECT current_user AS error_page"), status: :not_found
  end
end
