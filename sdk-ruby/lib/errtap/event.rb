require "json"

module ErrTap
  # Turns exceptions and values into what ErrTap accepts.
  module Event
    MAX_METADATA_BYTES = 32 * 1024
    SECRET = /password|passwd|passphrase|secret|authorization|cookie|token|api[-_]?key/i
    ROOT = begin
      "#{Dir.pwd}/"
    rescue SystemCallError # the folder was deleted
      "\0"
    end

    module_function

    def text(value, limit)
      string = value.to_s
      string = string.encoding == Encoding::BINARY ? string.dup.force_encoding("UTF-8") : string.encode("UTF-8", invalid: :replace, undef: :replace)
      string.scrub[0, limit]
    end

    # Plain JSON data with secrets removed.
    def clean(value, depth = 0)
      case value
      when nil, true, false, Integer then value
      when Float then value.finite? ? value : value.to_s
      when Hash
        return "[nested]" if depth > 5

        value.first(200).to_h do |key, item|
          [text(key, 200), SECRET.match?(text(key, 200)) ? "[redacted]" : clean(item, depth + 1)]
        end
      when Array then depth > 5 ? "[nested]" : value.first(200).map { |item| clean(item, depth + 1) }
      else text(value, 8192)
      end
    end

    # Merges, cleans and drops the largest entries until ErrTap accepts the rest.
    def metadata(*parts)
      result = clean(parts.compact.reduce({}) { |all, part| all.merge(part.transform_keys(&:to_s)) })
      result.delete(result.max_by { |key, value| JSON.generate(key => value).bytesize }.first) while JSON.generate(result).bytesize > MAX_METADATA_BYTES
      result
    end

    def describe(error)
      message = text(error.message, 2000)
      message.strip.empty? ? error.class.to_s : message
    rescue StandardError
      error.class.to_s
    end

    def stacktrace(error, message)
      lines = error.backtrace || caller.reject { |line| line.start_with?(__dir__, "#{__dir__}.rb") }
      frames = lines.first(100).map do |line|
        path, number, label = line.match(/\A(.+?):(\d+)(?::in [`'](.+)')?\z/m)&.captures
        path ? "    at #{label || "<main>"} (#{short(path)}:#{number})" : "    at #{line}"
      end
      text(["#{error.class}: #{message}", *frames].join("\n"), 50_000)
    end

    # The same on every machine and after a gem update, so one bug stays one issue.
    def short(path)
      case path
      when %r{.*/gems/([^/]+?)-(?:\d[^/]*|\h{7,})/(.*)}m then "ruby/gems/#{$1}/#{$2}"
      when %r{.*/(lib/ruby/\d.*)}m then $1
      else path.delete_prefix(ROOT)
      end
    end

    def causes(error)
      found = []
      while (error = error.cause) && found.size < 10
        found << text("#{error.class}: #{describe(error)}", 500)
      end
      found
    end
  end
end
