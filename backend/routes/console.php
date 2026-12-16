<?php

use Illuminate\Foundation\Inspiring;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\Schedule;

Artisan::command('inspire', function () {
    $this->comment(Inspiring::quote());
})->purpose('Display an inspiring quote');

// ------------------------------------------------------------------
// Scheduled automations (Asia/Manila).
// All commands short-circuit if Setting 'automation.enabled' is false,
// so a single toggle in the Settings UI pauses everything.
// Keep scheduled commands in the foreground. The scheduler container is
// dedicated to this work, and waiting for child exit codes prevents defunct
// PHP processes from accumulating under the long-running schedule worker.
// ------------------------------------------------------------------
$tz = env('APP_TIMEZONE', 'Asia/Manila');

// 00:05 — create only invoices due exactly seven Manila calendar days later.
// Missed dates are never caught up by this recurring schedule.
Schedule::command('automation:generate-recurring-invoices')
    ->dailyAt('00:05')
    ->timezone('Asia/Manila')
    ->withoutOverlapping(30);

// 02:00 — flip past-due invoices to overdue
Schedule::command('automation:update-overdue')
    ->dailyAt('02:00')
    ->timezone($tz)
    ->withoutOverlapping();

// 02:15 — gzipped pg_dump backup + retention prune
Schedule::command('automation:db-backup')
    ->dailyAt('02:15')
    ->timezone($tz)
    ->withoutOverlapping();

// Every minute — live DHCP mirror. This is deliberately read-only: it stores
// current lease state and exact customer matches locally but never changes a
// MikroTik lease, queue, DHCP server, VLAN, firewall, or unknown client.
Schedule::command('dhcp:sync --read-only')
    ->everyMinute()
    ->timezone($tz)
    ->withoutOverlapping();

// Every two minutes — apply only a tiny, exact-match static-lease batch after
// the read-only mirror has established current DHCP state. This deliberately
// avoids a long dashboard request or an all-at-once RouterOS write run.
$dhcpStaticBatchSize = min(10, max(1, (int) env('DHCP_STATIC_ENFORCEMENT_BATCH_SIZE', 2)));
Schedule::command('dhcp:enforce-static --limit=' . $dhcpStaticBatchSize)
    ->everyTwoMinutes()
    ->timezone($tz)
    ->withoutOverlapping();

// 08:00 — daily web-push reminders for unpaid invoices. Initial invoice
// emails are sent once when an invoice is created, not by this reminder job.
Schedule::command('automation:invoice-reminders')
    ->dailyAt('08:00')
    ->timezone($tz)
    ->withoutOverlapping();

// Every 10 minutes — recover only audited email/SMS records that were queued
// or failed and still have their single retry available. Null legacy audit
// records are intentionally excluded to prevent a historical bulk send.
Schedule::command('automation:recover-billing-deliveries')
    ->everyTenMinutes()
    ->timezone($tz)
    ->withoutOverlapping();

// Every minute — move durable mass-advisory recipient rows into Redis. The
// database is the outbox, so an HTTP/Redis interruption cannot lose a campaign.
Schedule::command('sms:dispatch-advisory-outbox --limit=100')
    ->everyMinute()
    ->timezone($tz)
    ->withoutOverlapping();

// Every minute — recover approved Messenger campaigns if their original
// Redis job was lost. Delivery is idempotent per campaign and conversation.
Schedule::command('facebook:dispatch-marketing-campaigns --limit=10')
    ->everyMinute()
    ->timezone($tz)
    ->withoutOverlapping();

// Every 5 minutes — reconcile billing and network suspension state.
Schedule::command('automation:auto-suspend')
    ->everyFiveMinutes()
    ->timezone($tz)
    ->withoutOverlapping();

// Every minute — settle paid PayMongo checkouts even if the browser return or
// payment webhook was missed.
Schedule::command('paymongo:reconcile-pending')
    ->everyMinute()
    ->timezone($tz)
    ->withoutOverlapping();

// Every ten minutes â€” reconcile the last two Manila days of PayMongo
// outgoing Send Funds history. Webhooks remain the fast path; this bounded
// idempotent sweep records successful transfers when a webhook was delayed or
// missed, and never changes provider state.
Schedule::call(function (): void {
    $today = \Illuminate\Support\Carbon::now('Asia/Manila');
    \Illuminate\Support\Facades\Artisan::call('paymongo:sync-transfer-history', [
        '--from' => $today->copy()->subDays(2)->toDateString(),
        '--to' => $today->toDateString(),
        '--execute' => true,
        '--confirm' => 'IMPORT PAYMONGO TRANSFER HISTORY',
    ]);
})->name('paymongo:sync-recent-outflows')
    ->everyTenMinutes()
    ->timezone($tz)
    ->withoutOverlapping();

// Every minute — end controlled Safe QoS tests. A failed verification restores
// only the original SolarNet-managed customer Simple Queue snapshot.
Schedule::command('qos:complete-safe-tests')
    ->everyMinute()
    ->timezone($tz)
    ->withoutOverlapping();

// Every minute — remove only expired, SolarNet-tagged temporary ONU access rules.
Schedule::command('onu-remote:cleanup')
    ->everyMinute()
    ->timezone($tz)
    ->withoutOverlapping();

// Daily — remove expired private photo evidence while preserving attendance.
Schedule::command('attendance:cleanup-photos')
    ->dailyAt('02:30')
    ->timezone($tz)
    ->withoutOverlapping();

// Just after Manila midnight, close forgotten punches from the prior day at
// 5:00 PM. This never creates overtime and is safe to rerun.
Schedule::command('attendance:close-stale')
    ->dailyAt('00:05')
    ->timezone($tz)
    ->withoutOverlapping();

// 12:00 Asia/Manila daily. Payslips are prepared and emailed one day before
// payday, then idempotently checked/retried on payday itself. Actual salary
// release remains a wallet-backed administrator action so accounting never
// records money as paid before Cash/BPI/GCash/Landbank disbursement occurs.
Schedule::command('payroll:process-scheduled')
    ->dailyAt('12:00')
    ->timezone($tz)
    ->withoutOverlapping();

// Phase 1 automatic collection planning. The command has an additional
// disabled-by-default environment and database gate, runs in the foreground,
// and records an idempotent planning run for every approved execution.
Schedule::command('collection:generate-daily-plans --execute --triggered-by=schedule')
    ->dailyAt((string) config('collection_planner.daily_at', '07:15'))
    ->timezone((string) config('collection_planner.timezone', 'Asia/Manila'))
    ->onOneServer()
    ->withoutOverlapping(60);
