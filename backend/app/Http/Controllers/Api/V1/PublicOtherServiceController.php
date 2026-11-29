<?php
namespace App\Http\Controllers\Api\V1;
use App\Http\Controllers\Controller;
use App\Models\OtherServiceInvoice;
class PublicOtherServiceController extends Controller
{
    public function show(string $id) { $statement = OtherServiceInvoice::with('customer:id,full_name')->findOrFail($id); return response()->json(['statement'=>$statement->only(['invoice_number','description','unit_price','quantity','total','balance','due_date','status']), 'customer'=>$statement->customer?->full_name]); }
}
