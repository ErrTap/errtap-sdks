module ErrTap
  # Rails reports failed requests, jobs and handled errors to its subscribers.
  class Subscriber
    # A cache that is down fails on every request, and Rails carries on without it.
    IGNORED = /_cache_store\.active_support\z/

    def report(error, handled:, severity:, context:, source: nil)
      return if IGNORED.match?(source.to_s) || expected?(error, source)

      details = { **context.except(:controller, :job), source:, handled: }
      job = context[:job]
      details.update(job: job.class.name, queue: job.queue_name) if job.respond_to?(:queue_name)
      ErrTap.capture_exception(error, level: severity.to_s, context: details)
    end

    private

    # Not found, bad parameters and others that Rails answers with a 4xx page.
    def expected?(error, source)
      source == "application.action_dispatch" &&
        ActionDispatch::ExceptionWrapper.status_code_for_exception(error.class.name) < 500
    end
  end

  class Railtie < Rails::Railtie
    initializer "errtap" do |app|
      # Puma reuses threads, and a new thread starts with a copy of its parent's scope.
      app.executor.to_run { ErrTap.clear_scope }
      app.executor.to_complete { ErrTap.clear_scope }
      Rails.error.subscribe(Subscriber.new)
      ActiveSupport.on_load(:action_controller) do
        prepend_before_action do
          ErrTap.set_tag(:method, request.request_method)
          ErrTap.set_context(requestId: request.request_id, controller: "#{self.class.name}##{action_name}")
          # The route, such as /orders/:id, never the address: that can hold private values.
          ErrTap.set_route(request.route_uri_pattern&.delete_suffix("(.:format)"))
        end
      end
    end
  end
end
