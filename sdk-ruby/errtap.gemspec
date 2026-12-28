require_relative "lib/errtap/version"

Gem::Specification.new do |spec|
  spec.name = "errtap"
  spec.version = ErrTap::VERSION
  spec.authors = ["ErrTap"]
  spec.summary = "ErrTap error tracking for Ruby and Rails"
  spec.homepage = "https://docs.errtap.com"
  spec.license = "MIT"
  spec.required_ruby_version = ">= 3.2"
  spec.files = Dir["lib/**/*.rb"] + ["README.md", "LICENSE"]
  spec.metadata = {
    "source_code_uri" => "https://github.com/ErrTap/errtap-sdks",
    "bug_tracker_uri" => "https://github.com/ErrTap/errtap-sdks/issues",
    "rubygems_mfa_required" => "true"
  }
end
