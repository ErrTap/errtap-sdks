<p align="center">
  <a href="https://www.errtap.com"><img src="https://raw.githubusercontent.com/ErrTap/errtap-sdks/main/assets/errtap.png" width="88" height="88" alt="ErrTap"></a>
</p>

# ErrTap for Ruby

Find out when your Ruby app breaks. Rails is built in, and there is nothing else to install.

## What it reports

- Errors in Rails controllers and background jobs
- Errors you handle with `Rails.error`
- Crashes in scripts, Rake tasks and `rails runner`
- Logs and errors you send yourself
- Cron jobs that fail or never run

It never sends parameters, headers, cookies, query strings or the values of your variables. Error messages are sent as they are, so [edit or drop events](#edit-or-drop-events) if yours contain private data.

## Install

You need Ruby 3.2 or later. For Rails, 7.2 or later.

```bash
bundle add errtap
```

[Sign in to ErrTap](https://app.errtap.com/login), open your project and copy the DSN from **Project settings → Client keys**. New to ErrTap? [Create an account](https://app.errtap.com/signup) first.

Without a DSN the gem stays off, so you can leave it unset on your own machine.

## Rails

```ruby
# config/initializers/errtap.rb
ErrTap.init(
  dsn: ENV["ERRTAP_DSN"],
  environment: Rails.env,
  release: ENV["GIT_SHA"] # your version or commit SHA
)
```

Each controller error shows the route, such as `/orders/:id`, the action and a request ID. Jobs show their name and queue. Pages that aren't found and other `4xx` responses are left out.

**Check that it works.** Add this route for a moment, open it and look under **Issues**.

```ruby
# config/routes.rb
get "/errtap-test", to: ->(_env) { raise "Testing ErrTap" }
```

To see who was affected, set the user in your `ApplicationController`:

```ruby
before_action { ErrTap.set_user(id: current_user.id) if current_user }
```

A job that uses `retry_on` is reported when its last attempt fails.

## Scripts and other apps

```ruby
require "errtap"

ErrTap.init(
  dsn: "https://et_<key>@api.errtap.com/<project>",
  environment: "production",
  release: "1.4.3" # your version or commit SHA
)

raise "Testing ErrTap"
```

Leave out the DSN and release to read them from `ERRTAP_DSN` and `ERRTAP_RELEASE`.

An error that ends a thread isn't reported by itself. Catch it there and use `capture_exception`.

## Report an error you catch

```ruby
begin
  charge(order)
rescue PaymentError => error
  ErrTap.capture_exception(error, tags: { flow: "checkout" }, context: { order: order.id })
end
```

In Rails, `Rails.error.handle { charge(order) }` reports it too.

## Add details

These last until the end of the Rails request or job:

```ruby
ErrTap.set_tag(:area, "billing")
ErrTap.set_context(cart: cart.id)
```

Elsewhere, use `ErrTap.scope { ... }` to remove them at the end of the block.

## Send logs

```ruby
ErrTap.log("Order placed", order_id: 42)
ErrTap.log("Stock is low", level: :warning, sku: "A1")
```

## Watch a cron job

Copy the URL from your monitor in ErrTap:

```ruby
ErrTap.cron(ENV["ERRTAP_CRON_URL"]) do
  send_invoices
end
```

ErrTap tells you if the job fails, runs too long or never starts.

## Edit or drop events

```ruby
ErrTap.init(
  before_send: ->(event) { event unless event[:type] == "Errno::ECONNRESET" }
)
```

Return `nil` to drop an event. In tags, context and the user, values under names such as `password`, `token` or `api_key` are replaced with `[redacted]`.

## Options

| Option | What it does |
| --- | --- |
| `dsn` | Where to send events |
| `environment` | Default: `production` |
| `release` | Your version or commit SHA |
| `tags` | Labels added to every event |
| `before_send` | Edit or drop each event |
| `endpoint` | The full error URL. Only needed with a bare key |

Events are sent in the background and don't slow your app down. They are flushed when the program ends. Call `ErrTap.flush` first if your platform freezes the process, as AWS Lambda does.

## Get help

- [Troubleshooting](https://docs.errtap.com/troubleshooting): nothing arrives, unreadable stack traces, `401` and `429`
- [Report a bug or request a feature](https://github.com/ErrTap/errtap-sdks/issues). Include the SDK version and a small example, without your keys.
- Security problem? Email [security@errtap.com](mailto:security@errtap.com) privately.

## License

[MIT](https://github.com/ErrTap/errtap-sdks/blob/main/LICENSE)
