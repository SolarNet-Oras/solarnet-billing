<?php
namespace App\Http\Controllers\Api\V1;

use App\Http\Controllers\Controller;
use App\Models\Customer;
use App\Models\OtherServiceInvoice;
use App\Models\PaymongoCheckout;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Str;

class OtherServiceInvoiceController extends Controller
{
    public function index() { return response()->json(['data'=>OtherServiceInvoice::with('customer:id,full_name,account_number,email')->latest()->paginate(50)]); }
    public function store(Request $request)
    {
        $data = $request->validate(['customer_id'=>'required|uuid','description'=>'required|string|max:500','unit_price'=>'required|numeric|min:0.01','quantity'=>'required|integer|min:1|max:100000','service_month'=>'required|date_format:Y-m','due_date'=>'nullable|date']);
        $customer = Customer::findOrFail($data['customer_id']);
        $total = round((float)$data['unit_price'] * (int)$data['quantity'], 2);
        $month = \Carbon\Carbon::createFromFormat('Y-m', $data['service_month'])->startOfMonth();
        $dueDate = $data['due_date'] ?? $month->copy()->day(min(30, $month->daysInMonth))->toDateString();
        $invoice = OtherServiceInvoice::create(array_merge($data, ['service_month'=>$month->toDateString(), 'due_date'=>$dueDate, 'invoice_number'=>'OS-'.now()->format('Ym').'-'.strtoupper(Str::random(6)), 'total'=>$total, 'paid_amount'=>0, 'balance'=>$total, 'issue_date'=>now()->toDateString(), 'status'=>'unpaid']));
        if ($customer->email) {
            $this->sendStatementEmail($invoice, $customer);
            $invoice->forceFill(['emailed_at'=>now()])->save();
        }
        return response()->json(['message'=>'Other-services statement created and emailed when a customer email is available.','invoice'=>$invoice->load('customer')], 201);
    }

    public function resend(string $id)
    {
        $invoice = OtherServiceInvoice::with('customer')->findOrFail($id);
        abort_if(blank($invoice->customer?->email), 422, 'Customer has no email address.');
        $this->sendStatementEmail($invoice, $invoice->customer);
        $invoice->forceFill(['emailed_at' => now()])->save();
        return response()->json(['message' => 'Other-services statement resent with Pay Now instructions.', 'invoice' => $invoice->fresh('customer')]);
    }

    private function sendStatementEmail(OtherServiceInvoice $invoice, Customer $customer): void
    {
        $payUrl = url('/other-services/pay/'.rawurlencode($invoice->id));
        Mail::raw("Dear {$customer->full_name},\n\nPlease find your SolarNet Other Services Statement of Account below.\n\nStatement No.: {$invoice->invoice_number}\nService: {$invoice->description}\nPrice per piece: PHP ".number_format((float)$invoice->unit_price,2)."\nQuantity: {$invoice->quantity}\nAmount due: PHP ".number_format((float)$invoice->total,2)."\nDue date: {$invoice->due_date->format('F j, Y')}\nStatus: ".strtoupper($invoice->status)."\n\nPAY NOW / QRPH: {$payUrl}\n\nOpen the secure link to display the statement and generate a one-time QRPh code. This statement is separate from your monthly internet billing statement. You may also pay cash through an authorized SolarNet representative; cash payments remain subject to office liquidation.\n\nSincerely,\nSolarNet Billing", function ($mail) use ($customer, $invoice) { $mail->to($customer->email)->subject('SolarNet Other Services Statement of Account - '.$invoice->invoice_number); });
    }

    public function recordPayment(Request $request, string $id)
    {
        // PayMongo payments are recorded only after provider confirmation by
        // PaymongoService. This management endpoint is intentionally limited
        // to an office-recorded cash receipt.
        $data = $request->validate(['amount'=>'required|numeric|min:0.01','payment_method'=>'required|in:cash']);
        $invoice = OtherServiceInvoice::findOrFail($id);
        abort_if((float) $invoice->balance <= 0, 422, 'This statement is already paid.');
        $amount = min((float)$data['amount'], (float)$invoice->balance);
        $invoice->paid_amount = (float)$invoice->paid_amount + $amount;
        $invoice->balance = max(0, (float)$invoice->total - (float)$invoice->paid_amount);
        $invoice->payment_method = $data['payment_method'];
        $invoice->status = $invoice->balance <= 0 ? 'paid' : 'partial';
        $invoice->paid_at = $invoice->balance <= 0 ? now() : $invoice->paid_at;
        $invoice->cash_liquidated = false;
        $invoice->save();
        // A cash receipt supersedes any still-open QR for this statement. The
        // provider callback must not double-credit a statement later.
        PaymongoCheckout::query()
            ->where('other_service_invoice_id', $invoice->id)
            ->whereIn('status', ['pending', 'processing'])
            ->update(['status' => 'cancelled']);
        return response()->json(['message'=>'Other-services payment recorded. Cash payments remain pending liquidation.','invoice'=>$invoice->fresh('customer')]);
    }

    public function liquidateCash(string $id)
    {
        $invoice = OtherServiceInvoice::findOrFail($id);
        abort_unless($invoice->payment_method === 'cash' && $invoice->status === 'paid', 422, 'Only fully paid cash statements can be liquidated.');
        $invoice->forceFill(['cash_liquidated' => true])->save();
        return response()->json(['message'=>'Cash payment liquidated.','invoice'=>$invoice->fresh('customer')]);
    }
}
