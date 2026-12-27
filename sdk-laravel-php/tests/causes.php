<?php
// Lightweight stand-ins for optional dependencies. Loaded only by tests/check.php.
namespace Twirp {
    interface Error {
        public function getErrorCode(): string;
    }
}

namespace Illuminate\Http\Client {
    class RequestException extends \Exception {
        public function __construct(public object $response) {
            parent::__construct('SECRET response body');
        }
    }
}

namespace Symfony\Component\Process\Exception {
    class ProcessFailedException extends \Exception {
        public function getProcess(): object {
            return new class {
                public function getExitCode(): int { return 17; }
            };
        }
    }
}

namespace {
    use ErrTap\ErrTap;
    use Illuminate\Http\Client\RequestException;
    use Symfony\Component\Process\Exception\ProcessFailedException;

    $rpc = new class('SECRET room') extends RuntimeException implements Twirp\Error {
        public function getErrorCode(): string { return 'not_found'; }
    };
    $http = new RequestException(new class {
        public function status(): int { return 429; }
    });
    $broken = new RequestException(new class {
        public function status(): int { throw new RuntimeException('SECRET accessor'); }
    });
    ErrTap::captureException($rpc);
    ErrTap::captureException($http);
    ErrTap::captureException(new ProcessFailedException('SECRET command and output'));
    ErrTap::captureException($broken);
    $reports = sent();
    check(count($reports) === 4, 'broken accessors cannot suppress delivery');
    check(!str_contains(json_encode($reports), 'SECRET'), 'no RPC details, body or process output');
    check($reports[0]['context']['errtapCause'] === 'rpc_not_found', 'RPC code');
    check($reports[1]['context']['errtapCause'] === 'http_429', 'HTTP status');
    check($reports[2]['context']['errtapCause'] === 'process_exit_17', 'exit status');
    check(!isset($reports[3]['context']['errtapCause']), 'broken accessor yields no cause');
}
