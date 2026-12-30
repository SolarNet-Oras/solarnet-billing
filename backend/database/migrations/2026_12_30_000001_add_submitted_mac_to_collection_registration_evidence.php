<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::table('collection_registration_evidence', function (Blueprint $table): void {
            $table->string('submitted_mac_address', 17)->nullable()->after('submitted_phone');
            $table->string('router_label_photo_path')->nullable()->change();
        });

        // Older collector submissions stored the typed MAC only in the audit
        // note. Preserve those values in the dedicated field so they appear
        // in the verification workspace after this migration.
        DB::table('collection_registration_evidence')
            ->select(['id', 'review_notes'])
            ->where('review_notes', 'like', 'Collector submitted MAC for administrator verification:%')
            ->get()
            ->each(function (object $row): void {
                if (preg_match('/verification:\s*([0-9A-Fa-f]{2}(?::[0-9A-Fa-f]{2}){5})/', (string) $row->review_notes, $matches)) {
                    DB::table('collection_registration_evidence')->where('id', $row->id)->update([
                        'submitted_mac_address' => strtoupper($matches[1]),
                    ]);
                }
            });
    }

    public function down(): void
    {
        Schema::table('collection_registration_evidence', function (Blueprint $table): void {
            $table->dropColumn('submitted_mac_address');
            $table->string('router_label_photo_path')->nullable(false)->change();
        });
    }
};
