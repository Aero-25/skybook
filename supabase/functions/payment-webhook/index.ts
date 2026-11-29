import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.4'
import { corsHeaders } from '../_shared/cors.ts'

const supabase=createClient(
  Deno.env.get('SUPABASE_URL') ?? '',
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? Deno.env.get('SERVICE_ROLE_KEY') ?? '',
  { auth:{persistSession:false} }
)

const json=(status:number,payload:Record<string,unknown>)=>new Response(JSON.stringify(payload),{
  status,
  headers:{...corsHeaders,'content-type':'application/json'}
})

const safeText=(value:unknown)=>String(value ?? '').trim()
const normalizeProvider=(value:unknown)=>safeText(value).toLowerCase().replace(/[\s-]+/g,'_')
const asNumber=(value:unknown,fallback=0)=>{
  const numeric=Number(value)
  return Number.isFinite(numeric) ? numeric : fallback
}
const readXmlTag=(xml:string,tag:string)=>{
  const match=xml.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`,'i'))
  return safeText(match?.[1] ?? '')
}
const timingSafeEqual=(left:string,right:string)=>{
  if(left.length!==right.length)return false
  let mismatch=0
  for(let index=0;index<left.length;index+=1){
    mismatch|=left.charCodeAt(index)^right.charCodeAt(index)
  }
  return mismatch===0
}
const toHex=(bytes:ArrayBuffer)=>[...new Uint8Array(bytes)].map(value=>value.toString(16).padStart(2,'0')).join('')

const verifyStripeWebhookSignature=async(rawBody:string,signatureHeader:string,secret:string)=>{
  const components=signatureHeader.split(',').map(part=>part.trim()).filter(Boolean)
  const timestamp=components.find(part=>part.startsWith('t='))?.slice(2) || ''
  const signatures=components.filter(part=>part.startsWith('v1=')).map(part=>part.slice(3)).filter(Boolean)
  if(!timestamp || !signatures.length){
    throw new Error('Stripe webhook signature header is missing the expected timestamp or v1 signature.')
  }

  const toleranceSeconds=Math.max(0,asNumber(Deno.env.get('STRIPE_WEBHOOK_TOLERANCE_SECONDS'),300))
  const timestampSeconds=asNumber(timestamp,0)
  if(toleranceSeconds>0 && timestampSeconds>0){
    const ageSeconds=Math.abs(Math.floor(Date.now()/1000)-timestampSeconds)
    if(ageSeconds>toleranceSeconds){
      throw new Error('Stripe webhook timestamp is outside the allowed tolerance.')
    }
  }

  const encoder=new TextEncoder()
  const cryptoKey=await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name:'HMAC', hash:'SHA-256' },
    false,
    ['sign']
  )
  const digest=await crypto.subtle.sign('HMAC',cryptoKey,encoder.encode(`${timestamp}.${rawBody}`))
  const expectedSignature=toHex(digest)
  if(!signatures.some(signature=>timingSafeEqual(signature,expectedSignature))){
    throw new Error('Stripe webhook signature could not be verified.')
  }
}

const recordHealthEvent=async(payload:{
  event_type:string
  severity:string
  summary:string
  detail?:string
  related_booking_id?:string | null
  metadata?:Record<string,unknown>
})=>{
  try{
    await supabase.from('system_health_events').insert({
      event_type:payload.event_type,
      severity:payload.severity,
      source:'payment-webhook',
      summary:payload.summary,
      detail:payload.detail || null,
      related_booking_id:payload.related_booking_id || null,
      status:'open',
      metadata:payload.metadata || {}
    })
  }catch{}
}

const parsePayload=async(request:Request,url:URL)=>{
  if(request.method==='GET')return { payload:Object.fromEntries(url.searchParams.entries()), rawText:'' }
  const contentType=request.headers.get('content-type') || ''
  const clone=request.clone()
  const rawText=await request.text()
  if(contentType.includes('application/json')){
    return { payload:rawText ? JSON.parse(rawText) : {}, rawText }
  }
  if(contentType.includes('application/x-www-form-urlencoded')){
    return { payload:Object.fromEntries(new URLSearchParams(rawText).entries()), rawText }
  }
  if(contentType.includes('multipart/form-data')){
    const formData=await clone.formData()
    return {
      payload:Object.fromEntries([...formData.entries()].map(([key,value])=>[key,String(value)])),
      rawText
    }
  }
  if(contentType.includes('xml') || rawText.trim().startsWith('<')){
    return {
      payload:{
        Result:readXmlTag(rawText,'Result'),
        ResultExplanation:readXmlTag(rawText,'ResultExplanation'),
        TransToken:readXmlTag(rawText,'TransToken'),
        TransRef:readXmlTag(rawText,'TransRef')
      },
      rawText
    }
  }
  return { payload:Object.fromEntries(new URLSearchParams(rawText).entries()), rawText }
}

const resolvePaymentId=(payload:Record<string,unknown>,url:URL)=>{
  const nestedObject=((payload.data as Record<string,unknown> | undefined)?.object ?? {}) as Record<string,unknown>
  const nestedMetadata=(nestedObject.metadata ?? {}) as Record<string,unknown>
  const payloadMetadata=(payload.metadata ?? {}) as Record<string,unknown>
  return safeText(
    url.searchParams.get('payment_id')
      || payload.payment_id
      || nestedMetadata.payment_id
      || payloadMetadata.payment_id
      || ''
  )
}

// Which verification path a payment row uses. Always derived from payments.provider in the
// database, never from the request (?provider= or payload fields are attacker-controlled).
const STRIPE_PROVIDERS=['stripe','apple_pay','google_pay']
const resolveGateway=(dbProvider:string)=>{
  if(STRIPE_PROVIDERS.includes(dbProvider))return 'stripe'
  if(dbProvider==='dpo')return 'dpo'
  return ''
}

const SETTLED_STATUSES=['paid','fully_paid']
const LOCKED_STATUSES=['paid','fully_paid','partially_paid','refunded']

const envSuffixForBrand=(brandCode:unknown)=>safeText(brandCode).toUpperCase().replace(/[^A-Z0-9]+/g,'_').replace(/^_+|_+$/g,'')
// Same lookup order as payment-initiate so the webhook uses the company token that created the DPO token.
const getBrandEnv=(baseKey:string,brandCode:unknown)=>{
  const suffix=envSuffixForBrand(brandCode)
  const baseWithoutPrefix=baseKey.replace(/^DPO_/,'')
  const candidates=suffix ? [`${baseKey}_${suffix}`,`DPO_${suffix}_${baseWithoutPrefix}`,`${suffix}_${baseKey}`,baseKey] : [baseKey]
  for(const key of candidates){
    const value=safeText(Deno.env.get(key))
    if(value)return value
  }
  return ''
}
const xmlEscape=(value:unknown)=>String(value ?? '')
  .replace(/&/g,'&amp;')
  .replace(/</g,'&lt;')
  .replace(/>/g,'&gt;')
  .replace(/"/g,'&quot;')
  .replace(/'/g,'&apos;')

type GatewayOutcome={
  // null = event carries no status change (ignored after recording nothing)
  status:'paid'|'failed'|'refunded'|'pending'|null
  amount:number
  currencyCode:string
  reference:string
  detail:string
}

const resolveStripeOutcome=(payload:Record<string,unknown>,payment:Record<string,unknown>):GatewayOutcome=>{
  const eventType=safeText(payload.type)
  const nestedObject=((payload.data as Record<string,unknown> | undefined)?.object ?? {}) as Record<string,unknown>
  const reference=safeText(nestedObject.payment_intent || nestedObject.id || payload.id)
  const currencyCode=safeText(nestedObject.currency || payment.currency_code).toUpperCase()
  if(['checkout.session.completed','checkout.session.async_payment_succeeded'].includes(eventType)){
    if(safeText(nestedObject.payment_status)!=='paid'){
      return { status:'pending', amount:0, currencyCode, reference, detail:eventType }
    }
    return { status:'paid', amount:asNumber(nestedObject.amount_total,0)/100, currencyCode, reference, detail:eventType }
  }
  if(['checkout.session.async_payment_failed','payment_intent.payment_failed'].includes(eventType)){
    return { status:'failed', amount:0, currencyCode, reference, detail:eventType }
  }
  if(eventType==='charge.refunded' && nestedObject.refunded===true){
    return { status:'refunded', amount:asNumber(nestedObject.amount_refunded,0)/100, currencyCode, reference, detail:eventType }
  }
  return { status:null, amount:0, currencyCode, reference, detail:eventType }
}

// Never trust DPO redirect/callback query params: ask DPO directly (verifyToken) about the
// TransToken we stored on the payment row when the token was created in payment-initiate.
const resolveDpoOutcome=async(payment:Record<string,unknown>):Promise<GatewayOutcome>=>{
  const metadata=(typeof payment.metadata === 'object' && payment.metadata ? payment.metadata : {}) as Record<string,unknown>
  const transToken=safeText(metadata.dpo_trans_token)
  const reference=safeText(metadata.dpo_trans_ref || transToken)
  const currencyFallback=safeText(metadata.dpo_currency || payment.currency_code).toUpperCase()
  if(!transToken){
    return { status:null, amount:0, currencyCode:currencyFallback, reference, detail:'No stored DPO TransToken for this payment.' }
  }
  const { data:booking }=await supabase.from('bookings').select('brand_code').eq('id',safeText(payment.booking_id)).maybeSingle()
  const brandCode=safeText(booking?.brand_code) || 'true-travel'
  const companyToken=getBrandEnv('DPO_COMPANY_TOKEN',brandCode)
  if(!companyToken)throw new Error('DPO_COMPANY_TOKEN is missing; cannot verify DPO payment.')
  const apiUrl=getBrandEnv('DPO_API_URL',brandCode) || 'https://secure.3gdirectpay.com/API/v6/'
  const response=await fetch(apiUrl,{
    method:'POST',
    headers:{
      Accept:'application/xml',
      'content-type':'application/xml; charset=utf-8'
    },
    body:`<?xml version="1.0" encoding="utf-8"?>
<API3G>
  <CompanyToken>${xmlEscape(companyToken)}</CompanyToken>
  <Request>verifyToken</Request>
  <TransactionToken>${xmlEscape(transToken)}</TransactionToken>
</API3G>`
  })
  const xmlResponse=await response.text()
  if(!response.ok)throw new Error(`DPO verifyToken failed with status ${response.status}.`)
  const result=readXmlTag(xmlResponse,'Result')
  const explanation=readXmlTag(xmlResponse,'ResultExplanation')
  const currencyCode=(readXmlTag(xmlResponse,'TransactionCurrency') || currencyFallback).toUpperCase()
  if(result==='000'){
    // Fall back to the amount the token was created for server-side (the token is bound to it).
    const amount=asNumber(readXmlTag(xmlResponse,'TransactionAmount'),asNumber(metadata.dpo_amount,0))
    return { status:'paid', amount, currencyCode, reference, detail:explanation || 'DPO verifyToken 000' }
  }
  // 901 declined, 903 payment time limit passed, 904 cancelled. Anything else (e.g. 900 not yet paid) is left pending.
  if(['901','903','904'].includes(result)){
    return { status:'failed', amount:0, currencyCode, reference, detail:explanation || `DPO verifyToken ${result}` }
  }
  return { status:null, amount:0, currencyCode, reference, detail:explanation || `DPO verifyToken ${result || 'no result'}` }
}

Deno.serve(async request=>{
  const url=new URL(request.url)
  if(request.method==='OPTIONS')return new Response('ok',{headers:corsHeaders})
  if(!['POST','GET'].includes(request.method))return json(405,{error:'Method not allowed.'})
  try{
    const { payload, rawText }=await parsePayload(request,url)
    const parsedPayload=payload as Record<string,unknown>
    const paymentId=resolvePaymentId(parsedPayload,url)
    if(!paymentId){
      await recordHealthEvent({
        event_type:'payment_callback',
        severity:'error',
        summary:'Payment webhook received without payment_id',
        detail:'The webhook payload did not include a resolvable payment_id.',
        metadata:{ payload:parsedPayload }
      })
      return json(400,{error:'payment_id is required.'})
    }

    const { data:payment,error:paymentError }=await supabase.from('payments').select('*').eq('id',paymentId).single()
    if(paymentError || !payment){
      await recordHealthEvent({
        event_type:'payment_callback',
        severity:'critical',
        summary:'Payment webhook could not match payment record',
        detail:String(paymentError?.message || 'Payment not found.'),
        metadata:{ payment_id:paymentId, payload:parsedPayload }
      })
      return json(404,{error:'Payment not found.'})
    }

    const paymentProvider=normalizeProvider(payment.provider)
    const gateway=resolveGateway(paymentProvider)
    if(!gateway){
      // manual_eft / custom / paypal have no verifiable webhook; they are settled by staff in the admin.
      return json(400,{error:'This payment provider does not accept webhooks.'})
    }
    if(request.method==='GET' && gateway!=='dpo'){
      return json(405,{error:'Method not allowed.'})
    }

    let outcome:GatewayOutcome
    if(gateway==='stripe'){
      if(request.method!=='POST'){
        return json(405,{error:'Method not allowed.'})
      }
      const stripeWebhookSecret=safeText(Deno.env.get('STRIPE_WEBHOOK_SECRET'))
      if(!stripeWebhookSecret){
        throw new Error('STRIPE_WEBHOOK_SECRET is required to verify Stripe webhooks.')
      }
      try{
        await verifyStripeWebhookSignature(rawText,request.headers.get('stripe-signature') || '',stripeWebhookSecret)
      }catch(error){
        return json(400,{error:error instanceof Error ? error.message : 'Stripe webhook signature could not be verified.'})
      }
      // The payment_id must come from the signed body, not from an unsigned ?payment_id= override.
      const nestedObject=((parsedPayload.data as Record<string,unknown> | undefined)?.object ?? {}) as Record<string,unknown>
      const signedPaymentId=safeText(((nestedObject.metadata ?? {}) as Record<string,unknown>).payment_id)
      if(signedPaymentId!==safeText(payment.id)){
        return json(400,{error:'Signed Stripe event does not belong to this payment.'})
      }
      outcome=resolveStripeOutcome(parsedPayload,payment)
    }else{
      outcome=await resolveDpoOutcome(payment)
    }

    const currentStatus=safeText(payment.status).toLowerCase()
    const paymentCurrency=safeText(payment.currency_code || 'NAD').toUpperCase()
    if(!outcome.status || outcome.status==='pending'){
      // Nothing to settle (unhandled event type, async payment still processing, DPO not yet paid).
      return json(200,{ok:true,status:currentStatus,ignored:true})
    }

    // Idempotency: a replayed or duplicate event for the same provider reference and outcome is a no-op.
    if(outcome.reference){
      const { data:existingTransaction,error:existingError }=await supabase
        .from('payment_transactions')
        .select('id')
        .eq('payment_id',payment.id)
        .eq('provider',paymentProvider)
        .eq('transaction_reference',outcome.reference)
        .eq('status',outcome.status)
        .limit(1)
        .maybeSingle()
      if(existingError)throw existingError
      if(existingTransaction)return json(200,{ok:true,status:currentStatus,duplicate:true})
    }

    let nextStatus:string=currentStatus
    let amountReceived=asNumber(payment.amount_received,0)
    let transactionStatus:string=outcome.status
    if(outcome.status==='paid'){
      if(outcome.currencyCode!==paymentCurrency || outcome.amount<=0){
        await recordHealthEvent({
          event_type:'payment_callback',
          severity:'critical',
          summary:'Payment callback amount/currency did not match the payment record',
          detail:`Received ${outcome.amount} ${outcome.currencyCode}; payment is in ${paymentCurrency}.`,
          related_booking_id:safeText(payment.booking_id),
          metadata:{ provider:paymentProvider, payment_id:paymentId, provider_reference:outcome.reference }
        })
        return json(400,{error:'Payment amount or currency mismatch.'})
      }
      amountReceived=Math.round((amountReceived+outcome.amount)*100)/100
      if(currentStatus!=='refunded'){
        nextStatus=amountReceived+0.005>=asNumber(payment.amount,0) ? 'paid' : 'partially_paid'
      }
      transactionStatus=nextStatus==='paid' ? 'paid' : 'partially_paid'
    }else if(outcome.status==='failed'){
      // A failed attempt never downgrades a payment that already has money on it.
      if(!LOCKED_STATUSES.includes(currentStatus))nextStatus='failed'
    }else if(outcome.status==='refunded'){
      nextStatus='refunded'
    }

    const transactionInsert=await supabase.from('payment_transactions').insert({
      payment_id:payment.id,
      provider:paymentProvider,
      transaction_reference:outcome.reference || null,
      transaction_type:'webhook',
      status:outcome.status==='paid' ? transactionStatus : outcome.status,
      amount:outcome.amount,
      currency_code:outcome.currencyCode || paymentCurrency,
      raw_payload:parsedPayload,
      reconciled_at:new Date().toISOString()
    })
    if(transactionInsert.error)throw transactionInsert.error

    const paymentUpdate=await supabase.from('payments').update({
      provider_reference:outcome.reference || payment.provider_reference || null,
      status:nextStatus,
      amount_received:amountReceived,
      paid_at:nextStatus==='paid' && !SETTLED_STATUSES.includes(currentStatus) ? new Date().toISOString() : payment.paid_at,
      metadata:{
        ...(typeof payment.metadata === 'object' && payment.metadata ? payment.metadata : {}),
        webhook_provider:gateway
      }
    }).eq('id',payment.id)
    if(paymentUpdate.error)throw paymentUpdate.error

    // Payment links are still usable, but a completed/failed payment no longer touches the
    // booking's status or payment_status — those are staff-controlled under the 4-status model
    // (provisional/finalised/cancelled/refunded) and are set from the admin, not by a webhook.
    // The payments/payment_transactions rows above already record the money moving.
    if(outcome.status==='failed'){
      await recordHealthEvent({
        event_type:'payment_callback',
        severity:'warning',
        summary:'Payment callback reported a failed payment',
        detail:outcome.detail || 'Gateway returned a failed payment status.',
        related_booking_id:safeText(payment.booking_id),
        metadata:{ provider:paymentProvider, payment_id:paymentId, provider_reference:outcome.reference }
      })
    }

    return json(200,{ok:true,status:nextStatus})
  }catch(error){
    await recordHealthEvent({
      event_type:'payment_callback',
      severity:'critical',
      summary:'Payment webhook processing failed',
      detail:error instanceof Error ? error.message : 'Unknown webhook processing error.'
    })
    return json(500,{error:error instanceof Error ? error.message : 'Payment webhook failed.'})
  }
})
