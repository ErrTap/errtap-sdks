# ruby test/rails_test.rb, with railties and activejob installed. Runs errtap_test.rb too.
require "rails"
require "action_controller/railtie"
require "active_job/railtie"
require_relative "errtap_test"

class OrdersController < ActionController::Base
  def show
    ErrTap.set_tag(:area, "billing")
    raise ArgumentError, "order lookup"
  end

  def plain = raise("plain")

  def missing = raise(ActionController::RoutingError, "nope")

  def handled
    Rails.error.handle { raise "handled" }
    head :ok
  end
end

class NightlyJob < ActiveJob::Base
  def perform = raise("nightly")
end

class TestApp < Rails::Application
  config.load_defaults Rails::VERSION::STRING.to_f
  config.eager_load = false
  config.consider_all_requests_local = false
  config.secret_key_base = "test"
  config.logger = Logger.new(nil)
  config.hosts.clear
  routes.append do
    get "/orders/:id", to: "orders#show"
    %w[plain missing handled].each { |action| get "/#{action}", to: "orders##{action}" }
  end
end
TestApp.initialize!

class RailsTest < ErrTapTest
  public_instance_methods.grep(/\Atest_/).each { |name| undef_method(name) }

  def get(path, headers = {})
    status, _, body = TestApp.call(Rack::MockRequest.env_for(path, headers))
    body.close if body.respond_to?(:close)
    status
  end

  def test_failed_requests_only_and_nothing_carries_over
    assert_equal 500, get("/orders/7?token=s3cr3t", "HTTP_X_REQUEST_ID" => "rid-1")
    assert_equal 404, get("/missing")
    assert_equal 404, get("/not-a-route")
    assert_equal 500, get("/plain")
    first, second, *rest = events
    assert_empty rest
    assert_equal ["ArgumentError", "/orders/:id"], first.values_at("type", "url")
    assert_equal ["rid-1", "OrdersController#show"], first["context"].values_at("requestId", "controller")
    assert_equal({ "service" => "api", "method" => "GET", "area" => "billing" }, first["tags"])
    assert_equal({ "service" => "api", "method" => "GET" }, second["tags"])
    refute_includes JSON.generate([first, second]), "s3cr3t"
  end

  def test_handled_errors_and_jobs
    assert_equal 200, get("/handled")
    assert_raises(RuntimeError) { NightlyJob.perform_now }
    assert_raises(RuntimeError) { ActiveJob::Base.execute(NightlyJob.new.serialize) }
    handled, job = events
    assert_equal ["handled", "warning", "/handled"], handled.values_at("message", "level", "url")
    assert_equal "nightly", job["message"]
    assert_equal %w[NightlyJob default], job["context"].values_at("job", "queue")
  end
end
