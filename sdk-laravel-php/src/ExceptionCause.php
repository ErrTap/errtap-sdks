<?php

namespace ErrTap;

use Throwable;

/** A closed vocabulary for reports, including applications with a custom reporter. */
final class ExceptionCause
{
    private const RPC = [
        'canceled', 'unknown', 'invalid_argument', 'malformed', 'deadline_exceeded',
        'not_found', 'bad_route', 'already_exists', 'permission_denied', 'unauthenticated',
        'resource_exhausted', 'failed_precondition', 'aborted', 'out_of_range',
        'unimplemented', 'internal', 'unavailable', 'data_loss',
    ];

    private const DRIVER = [
        1040 => 'db_capacity', 1045 => 'db_auth', 1054 => 'missing_column',
        1062 => 'duplicate_key', 1146 => 'missing_table', 1205 => 'lock_timeout',
        1213 => 'deadlock', 1451 => 'foreign_key', 1452 => 'foreign_key',
        2002 => 'db_connection', 2003 => 'db_connection', 2006 => 'connection_lost',
        2013 => 'connection_lost',
    ];
    private const STATE = [
        '23505' => 'duplicate_key', '23503' => 'foreign_key', '23502' => 'not_null',
        '40P01' => 'deadlock', '40001' => 'serialization_failure', '42P01' => 'missing_table',
        '42703' => 'missing_column', '28P01' => 'db_auth', '23000' => 'constraint',
    ];

    private const TYPES = [
        \Symfony\Component\Process\Exception\ProcessTimedOutException::class => 'process_timeout',
        \Illuminate\Http\Client\ConnectionException::class => 'http_connection',
        \GuzzleHttp\Exception\ConnectException::class => 'http_connection',
        \Illuminate\Validation\ValidationException::class => 'validation',
        \Illuminate\Database\Eloquent\ModelNotFoundException::class => 'model_missing',
        \Illuminate\Queue\TimeoutExceededException::class => 'timeout',
        \Illuminate\Queue\MaxAttemptsExceededException::class => 'attempts_exhausted',
        \RedisException::class => 'redis',
        \DivisionByZeroError::class => 'division_by_zero',
        \TypeError::class => 'type_mismatch',
        \JsonException::class => 'json_error',
    ];

    public static function isValid(mixed $code): bool
    {
        if (!is_string($code) || strlen($code) > 32) return false;
        return in_array($code, self::TYPES, true) || in_array($code, self::DRIVER, true)
            || in_array($code, self::STATE, true)
            || in_array($code, ['db_query', 'process_failed', 'http_failed', 'rpc_failed', 'undefined_key', 'undefined_method'], true)
            || (str_starts_with($code, 'rpc_') && in_array(substr($code, 4), self::RPC, true))
            || preg_match('/^http_[45][0-9]{2}$/D', $code) === 1
            || (preg_match('/^process_exit_[1-9][0-9]{0,2}$/D', $code) === 1 && (int) substr($code, 13) <= 255);
    }

    public static function from(Throwable $e): ?string
    {
        $result = null;
        for ($i = 0; $e && $i < 8; $i++, $e = $e->getPrevious()) {
            try {
                $code = self::classify($e);
                if ($code !== null && ($result === null || !in_array($code, ['db_query', 'http_failed', 'rpc_failed'], true))) {
                    $result = $code;
                }
            } catch (Throwable $ignored) {
                // A third-party accessor must never mask the original failure.
            }
        }
        return $result;
    }

    private static function classify(Throwable $e): ?string
    {
        // Match fixed PHP diagnostics locally, without copying any identifier.
        if ($e instanceof \ErrorException && str_starts_with($e->getMessage(), 'Undefined array key ')) {
            return 'undefined_key';
        }
        if ($e instanceof \Error && (str_starts_with($e->getMessage(), 'Call to undefined method ')
            || str_starts_with($e->getMessage(), 'Call to undefined function '))) {
            return 'undefined_method';
        }
        if ($e instanceof \PDOException) {
            $info = $e->errorInfo ?? [];
            return self::DRIVER[$info[1] ?? ''] ?? self::STATE[$info[0] ?? $e->getCode()] ?? 'db_query';
        }
        if ($e instanceof \Twirp\Error) {
            $code = $e->getErrorCode();
            return in_array($code, self::RPC, true) ? 'rpc_' . $code : 'rpc_failed';
        }
        if ($e instanceof \Symfony\Component\Process\Exception\ProcessFailedException) {
            $n = $e->getProcess()->getExitCode();
            return is_int($n) && $n > 0 && $n <= 255 ? 'process_exit_' . $n : 'process_failed';
        }
        if ($e instanceof \Illuminate\Http\Client\RequestException) {
            $status = $e->response->status();
        } elseif ($e instanceof \GuzzleHttp\Exception\RequestException) {
            $status = $e->getResponse()?->getStatusCode();
        } elseif ($e instanceof \Symfony\Component\HttpKernel\Exception\HttpExceptionInterface) {
            $status = $e->getStatusCode();
        } else {
            foreach (self::TYPES as $class => $code) {
                if ($e instanceof $class) return $code;
            }
            return null;
        }
        return is_int($status) && $status >= 400 && $status <= 599 ? 'http_' . $status : 'http_failed';
    }
}
