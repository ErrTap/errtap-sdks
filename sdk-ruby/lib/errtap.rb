require_relative "errtap/version"
require_relative "errtap/transport"
require_relative "errtap/event"

# Reports errors and logs from Ruby to ErrTap. https://docs.errtap.com/platforms/ruby
module ErrTap
  IDENTITY = { sdk: "ruby", sdkName: "errtap-ruby", sdkVersion: VERSION, ruby: RUBY_VERSION }.freeze
  LEVELS = %w[debug info warning error].freeze
  Client = Struct.new(:errors, :logs, :defaults, :tags, :before_send)
  private_constant :Client

  class << self
    # Starts reporting. Returns false, and does nothing, without a valid DSN.
    # The DSN and release fall back to ERRTAP_DSN and ERRTAP_RELEASE.
    def init(dsn: nil, environment: "production", release: nil, tags: {}, before_send: nil, endpoint: nil)
      key, errors, logs = Transport.resolve(dsn || ENV["ERRTAP_DSN"], endpoint)
      unless key
        @client = nil
        return false
      end

      release ||= ENV["ERRTAP_RELEASE"]
      defaults = { environment: Event.text(environment, 100) }
      defaults[:release] = Event.text(release, 100) if release
      @client = Client.new(Sender.new(errors, key), Sender.new(logs, key), defaults, tags, before_send)
      @at_exit ||= at_exit { finish($!) } || true
      true
    end

    # Reports an exception. The same exception object is only reported once.
    def capture_exception(error = $!, tags: nil, context: nil, user: nil, url: nil, level: "error", fingerprint: nil)
      return if @client.nil? || !error.is_a?(Exception) || error.instance_variable_defined?(:@__errtap)

      message = Event.describe(error)
      causes = Event.causes(error)
      event = { message:, type: Event.text(error.class, 200), stacktrace: Event.stacktrace(error, message), level: }
      submit_error(event, tags, causes.empty? ? context : { **(context || {}), causes: }, user, url, fingerprint)
      error.instance_variable_set(:@__errtap, true) unless error.frozen?
      nil
    rescue StandardError
      nil # reporting must never break the application
    end

    # Creates an issue without an exception.
    def capture_message(message, tags: nil, context: nil, user: nil, url: nil, level: "error", fingerprint: nil)
      return if @client.nil? || message.to_s.empty?

      submit_error({ message: Event.text(message, 2000), type: "Message", level: }, tags, context, user, url, fingerprint)
      nil
    rescue StandardError
      nil
    end

    # Sends a log line: ErrTap.log("Order placed", order_id: 42)
    def log(message, level: "info", **context)
      return if @client.nil? || message.to_s.empty?

      level = level.to_s.sub(/\Awarn\z/, "warning").sub(/\Afatal\z/, "error")
      level = "info" unless LEVELS.include?(level)
      submit(@client.logs, { message: Event.text(message, 8192), level: }, nil, context)
      nil
    rescue StandardError
      nil
    end

    # These last to the end of the Rails request or job, or of the scope block.
    def set_tag(name, value) = update(tags: { **scope_data[:tags].to_h, name.to_sym => value })
    def set_context(**fields) = update(context: { **scope_data[:context].to_h, **fields })

    # Says who was affected, such as set_user(id: 42). An ID is enough.
    def set_user(**user) = update(user:)

    # The page or route shown on each error, without private values.
    def set_route(route) = update(route:)

    # Tags, context and the user set inside are removed at the end.
    def scope
      before = scope_data
      yield
    ensure
      Fiber[:errtap] = before
    end

    def clear_scope = Fiber[:errtap] = nil

    # Tells a cron monitor how a job is going: start, success or failure. Duration is in seconds.
    def check_in(url, status = "success", run_id: nil, duration: nil, error: nil)
      body = { status: status.to_s, runId: run_id, error: error && Event.text(error, 1000),
               durationMs: duration && [(duration * 1000).to_i, 2_147_483_647].min }.compact
      Transport.post(url, JSON.generate(body), {}).is_a?(Net::HTTPSuccess)
    rescue StandardError
      false
    end

    # Wraps a scheduled job, so ErrTap knows when it starts, finishes, fails or never runs.
    def cron(url)
      run_id = SecureRandom.uuid
      began = clock
      check_in(url, "start", run_id:)
      result = yield
      check_in(url, "success", run_id:, duration: clock - began)
      result
    rescue Exception => error # rubocop:disable Lint/RescueException
      ok = error.is_a?(SystemExit) && error.success?
      capture_exception(error) if error.is_a?(StandardError)
      check_in(url, ok ? "success" : "failure", run_id:, duration: clock - began, error: ok ? nil : error.class.to_s)
      raise
    end

    # Waits for events to be sent. This happens by itself when your program ends.
    def flush(timeout = 5)
      return true if @client.nil?

      ends = clock + timeout
      @client.errors.flush(timeout) && @client.logs.flush([ends - clock, 0].max)
    end

    private

    def clock = Process.clock_gettime(Process::CLOCK_MONOTONIC)
    def scope_data = Fiber[:errtap] || {}
    def update(**changes) = Fiber[:errtap] = scope_data.merge(changes).freeze

    # Rake turns a crash into exit(1), which keeps the original error as its cause.
    def finish(error)
      error = error.cause if error.is_a?(SystemExit) && !error.success?
      capture_exception(error, level: "fatal") unless error.nil? || error.is_a?(SystemExit) || error.is_a?(SignalException)
      flush
    end

    def submit_error(event, tags, context, user, url, fingerprint)
      user ||= scope_data[:user]
      url ||= scope_data[:route]
      event[:user] = Event.metadata(user) if user && !user.empty?
      event[:url] = Event.text(url.to_s.sub(/[?#].*/m, ""), 2000) if url
      event[:fingerprint] = Event.text(fingerprint, 200) if fingerprint
      submit(@client.errors, event, tags, context)
    end

    def submit(sender, event, tags, context)
      event = {
        **@client.defaults, **event,
        tags: Event.metadata(@client.tags, scope_data[:tags], tags),
        context: Event.metadata(scope_data[:context], context, IDENTITY)
      }
      event = @client.before_send.call(event) if @client.before_send
      sender.send_event(JSON.generate(event)) if event
    end
  end
end

require_relative "errtap/railtie" if defined?(Rails::Railtie)
