# ruby test/errtap_test.rb
require "minitest/autorun"
require "open3"
require "socket"
require_relative "../lib/errtap"

RECEIVED = Queue.new
REPLIES = Queue.new
SERVER = TCPServer.new("127.0.0.1", 0)
HOST = "127.0.0.1:#{SERVER.addr[1]}".freeze
DSN = "http://et_test@#{HOST}/1".freeze
Thread.new do
  loop do
    Thread.new(SERVER.accept) do |socket|
      path = socket.gets.split[1]
      headers = {}
      while (line = socket.gets.chomp) != ""
        name, value = line.split(": ", 2)
        headers[name.downcase] = value
      end
      RECEIVED << [path, headers, JSON.parse(socket.read(headers["content-length"].to_i))]
      status, extra = REPLIES.empty? ? ["202 Accepted", ""] : REPLIES.pop
      socket.write("HTTP/1.1 #{status}\r\n#{extra}Content-Length: 0\r\nConnection: close\r\n\r\n")
      socket.close
    end
  end
end

class ErrTapTest < Minitest::Test
  def setup
    REPLIES.clear
    RECEIVED.clear
    assert ErrTap.init(dsn: DSN, release: "1.4.3", tags: { service: "api" })
  end

  def requests
    assert ErrTap.flush
    Array.new(RECEIVED.size) { RECEIVED.pop }
  end

  def events(path = "/ingest/error") = requests.select { |at,| at == path }.map(&:last)

  def test_dsn
    [nil, "", "nope", "https://et_a:b@x.test/1", "https://bad@x.test/1", "ftp://et_a@x.test/1", "et_bare"].each do |bad|
      assert_nil ErrTap::Transport.resolve(bad), bad.inspect
    end
    assert_equal ["et_a", "https://x.test:8443/ingest/error", "https://x.test:8443/ingest/log"],
                 ErrTap::Transport.resolve("https://et_a@x.test:8443/1")
    refute ErrTap.init(dsn: "nope")
    assert_nil ErrTap.capture_message("off")
  end

  def charge
    raise KeyError, "plan"
  rescue KeyError
    raise ArgumentError, "checkout failed"
  end

  def test_exception_is_reported_once_with_its_details
    begin
      charge
    rescue ArgumentError => error
      ErrTap.capture_exception(error, context: { api_key: "x", order: 7 }, url: "/orders/?token=secret")
      ErrTap.capture_exception(error)
    end
    sent = requests
    assert_equal 1, sent.size
    _, headers, event = sent.first
    assert_equal "DSN et_test", headers["authorization"]
    assert_equal ["ArgumentError", "checkout failed", "1.4.3", "/orders/"], event.values_at("type", "message", "release", "url")
    assert_match(/\A    at .*charge \(.*errtap_test\.rb:\d+\)\z/, event["stacktrace"].lines[1].chomp)
    assert_equal ["KeyError: plan"], event["context"]["causes"]
    assert_equal ["[redacted]", 7], event["context"].values_at("api_key", "order")
    assert_equal({ "service" => "api" }, event["tags"])
  end

  def test_scope_ends
    ErrTap.scope do
      ErrTap.set_tag(:area, "billing")
      ErrTap.set_user(id: 42)
      ErrTap.capture_message("inside")
    end
    ErrTap.capture_message("outside")
    inside, outside = events
    assert_equal ["billing", { "id" => 42 }], [inside["tags"]["area"], inside["user"]]
    refute outside["tags"].key?("area")
    refute outside.key?("user")
  end

  def test_logs
    ErrTap.log("Order placed", order_id: 42)
    ErrTap.log("Stock low", level: :warn)
    logs = events("/ingest/log")
    assert_equal [["info", "Order placed"], ["warning", "Stock low"]], logs.map { |l| l.values_at("level", "message") }
    assert_equal 42, logs[0]["context"]["order_id"]
  end

  def test_awkward_values_still_arrive
    hostile = Class.new(StandardError) { def message = raise("no") }
    looped = {}
    looped[:self] = looped
    ErrTap.capture_exception(hostile.new, context: { nan: Float::NAN, loop: looped, file: "\xFF".b, big: "x" * 60_000 })
    event = events.first
    assert_equal ["NaN", "\uFFFD"], event["context"].values_at("nan", "file")
    many = ErrTap::Event.metadata((1..9).to_h { |i| [i, "x" * 8000] })
    assert_operator JSON.generate(many).bytesize, :<=, 32 * 1024
  end

  def test_paths_are_the_same_on_every_machine
    { "/usr/lib/ruby/gems/3.4.0/gems/rack-3.1.0/lib/rack.rb" => "ruby/gems/rack/lib/rack.rb",
      "#{Dir.pwd}/vendor/bundle/ruby/3.4.0/bundler/gems/my-gem-abc1234def/lib/a.rb" => "ruby/gems/my-gem/lib/a.rb",
      "/usr/lib/ruby/3.4.0/json/common.rb" => "lib/ruby/3.4.0/json/common.rb",
      "#{Dir.pwd}/app/models/order.rb" => "app/models/order.rb" }.each do |path, expected|
      assert_equal expected, ErrTap::Event.short(path)
    end
  end

  def test_retries_then_waits_when_told_to
    REPLIES << ["503 Unavailable", ""]
    ErrTap.capture_message("retried")
    first, second = requests
    assert_equal first[1]["idempotency-key"], second[1]["idempotency-key"]
    REPLIES << ["429 Too Many", "Retry-After: 60\r\n"]
    ErrTap.capture_message("limited")
    assert_equal 1, requests.size
    ErrTap.capture_message("dropped")
    assert_empty requests
  end

  def test_before_send
    ErrTap.init(dsn: DSN, before_send: ->(e) { e.merge(message: "edited") unless e[:message] == "noise" })
    ErrTap.capture_message("noise")
    ErrTap.capture_message("kept")
    assert_equal ["edited"], events.map { |e| e["message"] }
  end

  def test_cron
    url = "http://#{HOST}/ingest/heartbeat/abc"
    assert_equal 3, ErrTap.cron(url) { 3 }
    assert_raises(SystemExit) { ErrTap.cron(url) { exit } }
    assert_raises(RuntimeError) { ErrTap.cron(url) { raise "nightly" } }
    sent = requests
    beats = sent.select { |path,| path.include?("heartbeat") }.map(&:last)
    assert_equal %w[start success start success start failure], beats.map { |b| b["status"] }
    assert_equal beats[4]["runId"], beats[5]["runId"]
    assert_equal ["nightly"], (sent.map(&:last) - beats).map { |e| e["message"] }
  end

  def run_script(code)
    Open3.capture3({ "ERRTAP_DSN" => DSN }, RbConfig.ruby, "-I", File.expand_path("../lib", __dir__), "-e",
                   "require 'errtap'; ErrTap.init\n#{code}")
  end

  def test_crashes_are_sent_before_the_program_ends
    _, stderr, status = run_script("raise 'main'")
    refute status.success?
    assert_includes stderr, "main"
    run_script("begin; raise 'as rake does'; rescue => e; exit(false); end")
    run_script("exit 1")
    assert_equal [["main", "fatal"], ["as rake does", "fatal"]], requests.map { |r| r.last.values_at("message", "level") }
  end

  def test_forked_workers_report
    _, stderr, status = run_script("ErrTap.capture_message('parent'); ErrTap.flush
      Process.wait(fork { ErrTap.capture_message('child') })")
    assert status.success?, stderr
    assert_equal %w[parent child], requests.map { |r| r.last["message"] }
  end
end
