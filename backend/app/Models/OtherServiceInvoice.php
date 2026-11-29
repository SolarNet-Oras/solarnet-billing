<?php
namespace App\Models;

use App\Models\Concerns\BelongsToTenant;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;

class OtherServiceInvoice extends Model
{
    use BelongsToTenant, HasUuids;
    protected $fillable = ['tenant_id','customer_id','invoice_number','description','unit_price','quantity','total','paid_amount','balance','service_month','issue_date','due_date','status','payment_method','paid_at','cash_liquidated','emailed_at'];
    protected $casts = ['unit_price'=>'decimal:2','total'=>'decimal:2','paid_amount'=>'decimal:2','balance'=>'decimal:2','service_month'=>'date','issue_date'=>'date','due_date'=>'date','paid_at'=>'datetime','emailed_at'=>'datetime','cash_liquidated'=>'boolean'];
    public function customer() { return $this->belongsTo(Customer::class); }
}
