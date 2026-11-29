<?php
use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;
return new class extends Migration {
    public function up(): void { Schema::table('other_service_invoices', function (Blueprint $table) { $table->date('service_month')->nullable()->index(); }); }
    public function down(): void { Schema::table('other_service_invoices', fn (Blueprint $table) => $table->dropColumn('service_month')); }
};
