<?php
namespace App\Http\Controllers\Api\V1;

use App\Http\Controllers\Controller;
use App\Models\Customer;
use App\Models\OtherServiceInvoice;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Str;

class OtherServiceInvoiceController extends Controller
{
    public function index() { return response()->json(['data'=>OtherServiceInvoice::with('customer:id,full_name,account_number,email')->latest()->paginate(50)]); }
    public function store(Request $request)
    {
        $data = $request->validate(['customer_id'=>'required|uuid','description'=>'required|string|max:500','unit_price'=>'required|numeric|min:0.01','quantity'=>'required|integer|min:1|max:100000','due_date'=>'required|date']);
        $customer = Customer::findOrFail($data['customer_id']);
        $total = round((float)$data['unit_price'] * (int)$data['quantity'], 2);
        $invoice = OtherServiceInvoice::create(array_merge($data, ['invoice_number'=>'OS-'.now()->format('Ym').'-'.strtoupper(Str::random(6)), 'total'=>$total, 'issue_date'=>now()->toDateString(), 'status'=>'sent']));
        if ($customer->email) {
            Mail::raw("Other services statement {$invoice->invoice_number}\n{$invoice->description}\nQuantity: {$invoice->quantity}\nTotal: PHP ".number_format($total,2)."\nDue: {$invoice->due_date->toDateString()}", function ($mail) use ($customer, $invoice) { $mail->to($customer->email)->subject('Other services statement '.$invoice->invoice_number); });
            $invoice->forceFill(['emailed_at'=>now()])->save();
        }
        return response()->json(['message'=>'Other-services statement created and emailed when a customer email is available.','invoice'=>$invoice->load('customer')], 201);
    }
}
