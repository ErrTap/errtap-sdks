require "json"
require "net/http"
require "securerandom"
require "time"
require "uri"

module ErrTap
  # Sends events in the background. Never raises into the application.
  module Transport
    module_function

    def http_url(raw)
      url = URI.parse(raw.to_s)
      url if url.is_a?(URI::HTTP) && !url.host.to_s.empty? && url.query.nil? && url.fragment.nil?
    rescue URI::Error
      nil
    end

    # The key, error URL and log URL, or nil when the DSN is missing or invalid.
    def resolve(dsn, endpoint = nil)
      key = dsn.to_s.strip
      if (url = http_url(key)) && url.user
        return if url.password

        key = url.user
        endpoint ||= "#{origin(url)}/ingest/error"
      end
      target = http_url(endpoint)
      return unless key.match?(/\Aet_[A-Za-z0-9_-]+\z/) && target && target.userinfo.nil?

      [key, endpoint, "#{origin(target)}/ingest/log"]
    end

    def origin(url) = "#{url.scheme}://#{url.host}:#{url.port}"

    def post(url, body, headers)
      url = URI.parse(url)
      Net::HTTP.start(url.host, url.port, use_ssl: url.scheme == "https",
                      open_timeout: 5, read_timeout: 5, write_timeout: 5) do |http|
        http.post(url.request_uri, body, "Content-Type" => "application/json",
                  "User-Agent" => "errtap-ruby/#{VERSION}", **headers)
      end
    end
  end

  # One per endpoint, so a flood of logs can't hold up an error.
  class Sender
    MAX_PENDING = 100

    def initialize(url, key)
      @url = url
      @key = key
      reset
    end

    def send_event(body)
      reset if @pid != Process.pid # threads don't survive a fork, as in Puma workers
      @lock.synchronize do
        return if @pending >= MAX_PENDING || now < @paused_until

        @pending += 1
        @queue << body
        @thread = Thread.new { run } unless @thread&.alive?
        @changed.broadcast
      end
    end

    def flush(timeout)
      return true if @pid != Process.pid

      ends = now + timeout
      @lock.synchronize do
        while @pending.positive?
          left = ends - now
          return false if left <= 0

          @changed.wait(@lock, left)
        end
      end
      true
    end

    private

    def now = Process.clock_gettime(Process::CLOCK_MONOTONIC)

    def reset
      @pid = Process.pid
      @lock = Mutex.new
      @changed = ConditionVariable.new
      @queue = []
      @pending = 0
      @paused_until = 0
      @thread = nil
    end

    def run
      loop do
        body = @lock.synchronize do
          @changed.wait(@lock) while @queue.empty?
          @queue.shift
        end
        begin
          deliver(body)
        rescue StandardError
          nil # losing one event is better than losing the thread
        ensure
          @lock.synchronize do
            @pending -= 1
            @changed.broadcast
          end
        end
      end
    end

    def deliver(body)
      headers = { "Authorization" => "DSN #{@key}", "Idempotency-Key" => SecureRandom.uuid }
      3.times do |attempt|
        sleep(attempt * 0.2)
        return if now < @paused_until

        begin
          response = Transport.post(@url, body, headers)
        rescue SystemCallError, IOError, SocketError, Timeout::Error, OpenSSL::SSL::SSLError
          next
        end
        status = response.code.to_i
        return @paused_until = now + retry_after(response) if status == 429
        return if status < 500 && status != 408
      end
    end

    def retry_after(response)
      raw = response["Retry-After"].to_s
      delay = raw.match?(/\A\d+\z/) ? raw.to_i : Time.httpdate(raw) - Time.now
      delay = [delay, 3600].min if %w[monthly_quota priority_reserve].include?(response["X-ErrTap-Intake-Reason"])
      [delay, 0].max
    rescue ArgumentError
      60
    end
  end
end
