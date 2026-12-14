import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.4'
import { PDFDocument, StandardFonts, rgb } from 'https://esm.sh/pdf-lib@1.17.1'
import { corsHeaders } from '../_shared/cors.ts'
import { createSupportTicket } from './support-tickets.ts'

const supabaseUrl=Deno.env.get('SUPABASE_URL') ?? ''
const supabaseAnonKey=Deno.env.get('SUPABASE_ANON_KEY') ?? ''
const supabaseServiceRoleKey=Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? Deno.env.get('SERVICE_ROLE_KEY') ?? ''
const adminClient=createClient(supabaseUrl,supabaseServiceRoleKey,{auth:{persistSession:false}})

type Json=Record<string,unknown>
type SearchResult={ kind:string, id:string, label:string, meta:string, action:string, booking_id?:string | null }

const SKYBOOK_PERMISSION_CATALOG=[
  { key:'dashboard', label:'Dashboard', description:'Access the command center and operational snapshots.' },
  { key:'calendar', label:'Calendar', description:'Use the day, week, and month operations calendar.' },
  { key:'reports', label:'Reports', description:'View commercial, finance, and performance reporting.' },
  { key:'reconciliation', label:'Reconciliation', description:'Match payments, guest invoices, refunds, commissions, and operator payouts.' },
  { key:'health', label:'System Health', description:'Inspect jobs, email failures, webhook issues, and callback health.' },
  { key:'bookings', label:'Bookings', description:'Create, edit, confirm, cancel, and resend bookings.' },
  { key:'customers', label:'Customers', description:'View customer history and guest records.' },
  { key:'payments', label:'Payments', description:'Track guest payments and payment reconciliation.' },
  { key:'services', label:'Services', description:'Manage services, packages, and catalog setup.' },
  { key:'engine', label:'Booking Engine', description:'Manage schedules, blackout dates, vouchers, resources, and operators.' },
  { key:'finance', label:'Finance', description:'Manage office invoices, refunds, commissions, and settlements.' },
  { key:'settings', label:'Settings', description:'Change booking configuration and platform settings.' },
  { key:'emails', label:'Email Templates', description:'Manage operational email templates and communication tooling.' },
  { key:'admin_users', label:'Admin Users', description:'Grant staff access, roles, and section permissions.' }
] as const

const SKYBOOK_PERMISSION_KEYS=SKYBOOK_PERMISSION_CATALOG.map(item=>item.key)

const SKYBOOK_ROLE_DEFAULTS:Record<string,Record<string,boolean>>={
  super_admin:Object.fromEntries(SKYBOOK_PERMISSION_KEYS.map(key=>[key,true])),
  manager:Object.fromEntries(SKYBOOK_PERMISSION_KEYS.map(key=>[key,true])),
  booking_agent:{
    dashboard:true,
    calendar:true,
    reports:false,
    reconciliation:false,
    health:false,
    bookings:true,
    customers:true,
    payments:false,
    services:false,
    engine:false,
    finance:false,
    settings:false,
    emails:false,
    admin_users:false
  },
  finance:{
    dashboard:true,
    calendar:false,
    reports:true,
    reconciliation:true,
    health:true,
    bookings:true,
    customers:true,
    payments:true,
    services:false,
    engine:false,
    finance:true,
    settings:false,
    emails:false,
    admin_users:false
  },
  reservations:{
    dashboard:true,
    calendar:true,
    reports:false,
    reconciliation:false,
    health:false,
    bookings:true,
    customers:true,
    payments:false,
    services:false,
    engine:false,
    finance:false,
    settings:false,
    emails:false,
    admin_users:false
  },
  operations:{
    dashboard:true,
    calendar:true,
    reports:true,
    reconciliation:false,
    health:true,
    bookings:true,
    customers:true,
    payments:false,
    services:false,
    engine:true,
    finance:false,
    settings:false,
    emails:false,
    admin_users:false
  },
  supplier_management:{
    dashboard:true,
    calendar:true,
    reports:true,
    reconciliation:true,
    health:true,
    bookings:true,
    customers:false,
    payments:false,
    services:false,
    engine:true,
    finance:true,
    settings:false,
    emails:false,
    admin_users:false
  }
}

const BOOKING_STATUS_TRANSITIONS:Record<string,string[]>={
  // Four statuses only: a website booking starts provisional, an admin-created one starts
  // finalised directly. Cancelled and refunded are the only ways off finalised (besides no-show,
  // which is a cancellation with a reason — see isNoShowWorkflow).
  provisional:['finalised','cancelled'],
  finalised:['cancelled','refunded'],
  cancelled:['finalised','provisional'],
  refunded:[]
}

const DEFAULT_OPS_TEMPLATES={
  internalNoteTemplates:[
    'Follow up with guest about pickup timing, meeting point, and dietary notes.',
    'Payment chase required before confirmation can be finalized.',
    'Supplier confirmation required before documents can be released.'
  ],
  cancellationReasonTemplates:[
    'Guest changed travel dates.',
    'Operator or supplier unavailable.',
    'Weather or safety hold.'
  ],
  refundReasonTemplates:[
    'Service cancelled before departure.',
    'Duplicate payment received.',
    'Partial refund approved by finance.'
  ]
}
const DOCUMENT_BUCKET='skybook-documents'
const MEMORY_BUCKET='tour-memories'
const SERVICE_IMAGE_BUCKET='service-images'
const MEMORY_MIME_TYPES=new Set(['image/jpeg','image/png','image/webp','image/avif'])
const DEFAULT_QUEUE_SETTINGS={
  enabled:true,
  autoProcessOnBootstrap:true,
  reminderDelayHours:12,
  maxJobsPerSweep:25
}
const DEFAULT_AUTOMATION_RULES={
  autoConfirmPaidBookings:true,
  autoCompletePastConfirmedBookings:true,
  autoCancelExpiredAwaitingPayment:false,
  awaitingPaymentExpiryHours:48,
  sendOnBookingMade:true,
  sendOnBookingConfirmed:false,
  sendOnPaymentReceived:false,
  sendOnCancellationRefund:false
}
const DEFAULT_BOOKING_FORM_FIELDS:Json[]=[]
const BOOKING_FORM_FIELD_TYPES=new Set(['text','textarea','select','checkbox','number','date','email','tel'])
const MANUAL_PAYMENT_TYPES=new Set(['cash','eft','bank_transfer','card','voucher','other'])
const BRAND_SUPPORT_EMAILS={
  'true-travel':'bookings@truetravelnam.net',
  iventure:'bookings@iventuretours.net'
}
const BRAND_CONSULTANT_EMAILS={
  'true-travel':'bookings@truetravelnam.net',
  iventure:'bookings@iventuretours.net'
}
const BRAND_RESEND_KEYS:Record<string,string>={} // kept for backwards compat, unused
const BRAND_EMAIL_NAMES={
  'true-travel':'True Travel',
  iventure:'Iventure'
}
// Brands removed from SkyBook, and the brand that now handles their guests.
// True Travel has merged into Iventure and is no longer a brand here: its
// website keeps sending bookings until it closes, and each one is booked as an
// Iventure booking (IV reference, Iventure emails and invoices). metadata.site_brand
// keeps the website it came from, so the guest gets a welcome note and staff
// can see where the booking was made. Its older bookings were moved to Iventure
// by migration 202612140002 (metadata.former_brand keeps the old brand).
// The True Travel website closes at the end of February 2027.
const RETIRED_BRANDS:Record<string,{ successor:string }>={
  'true-travel':{ successor:'iventure' }
}
const DEFAULT_BOOKING_BRAND='iventure'
const successorBrand=(code:unknown)=>{
  const normalized=String(code ?? '').trim()
  return RETIRED_BRANDS[normalized]?.successor || normalized
}
const isRetiredBrand=(code:unknown)=>Boolean(RETIRED_BRANDS[String(code ?? '').trim()])
const DEFAULT_BRAND_DIRECTORY:Record<string,Json>={
  'true-travel':{
    code:'true-travel',
    name:'True Travel',
    booking_prefix:'TT',
    invoice_prefix:'TTN',
    logo_url:'https://asagrwkixsaltkkrqdsz.supabase.co/storage/v1/object/public/True%20Travel/TT_Logo-removebg-preview.png',
    support_email:BRAND_SUPPORT_EMAILS['true-travel'],
    support_phone:'+264813224270',
    support_whatsapp:'+264813224270',
    website_url:'https://truetravelnam.net',
    document_company_line:'True Travel coastal reservations',
    document_footer:'Atlantic Street, Waterfront, Walvis Bay, Namibia',
    document_banking_line:'True Travel invoices show the latest SkyBook balance. Use the invoice number or booking reference as payment reference.',
    document_support_line:'bookings@truetravelnam.net · +264 81 322 4270'
  },
  iventure:{
    code:'iventure',
    name:'Iventure',
    booking_prefix:'IV',
    invoice_prefix:'IVT',
    // The file behind the old storage URL (Iventure/IV Logo.png) is gone, so guest
    // emails showed a broken image and invoices fell back to text. The white long
    // logo sits on the dark email header and the gold invoice header alike.
    logo_url:'https://www.iventuretours.net/assets/media/brand/iv-logo-long-white.png',
    support_email:BRAND_SUPPORT_EMAILS.iventure,
    support_phone:'+264813224270',
    support_whatsapp:'+264813224270',
    website_url:'https://iventuretours.net',
    document_company_line:'Iventure desert-coast expedition desk',
    document_footer:'Walvis Bay, Namibia',
    document_banking_line:'Iventure invoices show the latest SkyBook balance. Use the invoice number or booking reference as payment reference.',
    document_support_line:'info@iventuretours.net · +264 81 322 4270'
  }
}

const json=(status:number,payload:Json)=>new Response(JSON.stringify(payload),{
  status,
  headers:{...corsHeaders,'content-type':'application/json'}
})

const readBody=async(request:Request)=>{
  const contentType=request.headers.get('content-type')||''
  // navigator.sendBeacon can only avoid a CORS preflight with a safelisted
  // content type, so analytics beacons arrive as text/plain carrying JSON.
  // An empty content type is treated the same way for the same reason.
  const isJson=contentType.includes('application/json')
  const isBeacon=contentType.includes('text/plain')||contentType===''
  if(!isJson&&!isBeacon)return {}
  try{
    if(isJson)return await request.json()
    const text=await request.text()
    return text ? JSON.parse(text) : {}
  }catch{return {}}
}

const normalizeText=(value:unknown)=>String(value ?? '').trim()
const getDefaultBrandProfile=(code:unknown)=>{
  const normalized=normalizeText(code) || 'true-travel'
  return (DEFAULT_BRAND_DIRECTORY[normalized as keyof typeof DEFAULT_BRAND_DIRECTORY] || DEFAULT_BRAND_DIRECTORY['true-travel']) as Json
}
const mergeBrandProfile=(brand:Json={})=>{
  const metadata=typeof brand?.metadata==='object' && brand.metadata && !Array.isArray(brand.metadata) ? brand.metadata as Json : {}
  const fallback=getDefaultBrandProfile(brand.code)
  return {
    ...fallback,
    ...brand,
    code:normalizeText(brand.code || fallback.code) || normalizeText(fallback.code),
    name:normalizeText(brand.name || metadata.name || fallback.name) || normalizeText(fallback.name),
    booking_prefix:normalizeText(brand.booking_prefix || metadata.booking_prefix || fallback.booking_prefix) || normalizeText(fallback.booking_prefix),
    invoice_prefix:normalizeText(brand.invoice_prefix || metadata.invoice_prefix || fallback.invoice_prefix) || normalizeText(fallback.invoice_prefix || fallback.booking_prefix),
    logo_url:normalizeText(brand.logo_url || metadata.logo_url || fallback.logo_url) || normalizeText(fallback.logo_url),
    support_email:normalizeText(brand.support_email || metadata.support_email || fallback.support_email) || normalizeText(fallback.support_email),
    support_phone:normalizeText(brand.support_phone || metadata.support_phone || fallback.support_phone) || normalizeText(fallback.support_phone),
    support_whatsapp:normalizeText(brand.support_whatsapp || metadata.support_whatsapp || fallback.support_whatsapp) || normalizeText(fallback.support_whatsapp),
    website_url:normalizeText(brand.website_url || metadata.website_url || fallback.website_url) || normalizeText(fallback.website_url),
    document_company_line:normalizeText(brand.document_company_line || metadata.document_company_line || fallback.document_company_line) || normalizeText(fallback.document_company_line),
    document_footer:normalizeText(brand.document_footer || metadata.document_footer || fallback.document_footer) || normalizeText(fallback.document_footer),
    document_support_line:normalizeText(brand.document_support_line || metadata.document_support_line || fallback.document_support_line) || normalizeText(fallback.document_support_line)
  }
}
const normalizeUsername=(value:unknown)=>normalizeText(value).toLowerCase().replace(/[^a-z0-9._-]/g,'')
const fallbackUsernameFromEmail=(value:unknown)=>normalizeUsername(normalizeText(value).split('@')[0] || '')
const resolveAuthUsername=(user:Json={})=>normalizeUsername(user.user_metadata?.username) || fallbackUsernameFromEmail(user.email)
const createInternalAdminEmail=username=>`${normalizeUsername(username)}@skybook.local`
// A booking taken without an email gets a generated address so its customer record is unique. It is
// not a mailbox: it is shown as "NA" (or left out) and never emailed.
const isPlaceholderEmail=(value:unknown)=>/@skybook\.placeholder$/i.test(normalizeText(value))
const realEmail=(value:unknown)=>isPlaceholderEmail(value) ? '' : normalizeText(value)
const displayLabel=(value:unknown)=>normalizeText(value).replace(/_/g,' ').trim()
const nowIso=()=>new Date().toISOString()
const parseDateValue=(value:string)=>{
  const normalized=normalizeText(value)
  if(!normalized)return null
  const stamp=normalized.includes('T') ? normalized : `${normalized}T00:00:00`
  const next=new Date(stamp)
  return Number.isNaN(next.getTime()) ? null : next
}
const sanitizePermissionMap=(input:unknown)=>{
  const source=typeof input==='object' && input ? input as Record<string,unknown> : {}
  return Object.fromEntries(SKYBOOK_PERMISSION_KEYS.filter(key=>key in source).map(key=>[key,Boolean(source[key])]))
}
const resolveProfilePermissions=(profile:Json={})=>{
  const role=normalizeText(profile.role).toLowerCase() || 'booking_agent'
  const defaults=SKYBOOK_ROLE_DEFAULTS[role] || SKYBOOK_ROLE_DEFAULTS.booking_agent
  const overrides=sanitizePermissionMap(profile.permissions)
  return {...defaults,...overrides}
}
const hasSkybookPermission=(profile:Json,key:string)=>Boolean(resolveProfilePermissions(profile)[key])
const requireSkybookPermission=(profile:Json,key:string)=>{
  if(!hasSkybookPermission(profile,key))throw new Error(`You do not have access to ${key.replace(/_/g,' ')}.`)
}
const requireSuperAdmin=(profile:Json)=>{
  const role=normalizeText(profile.role)
  if(role!=='super_admin'&&role!=='manager'){
    throw new Error('Manager or super admin access is required for admin user management.')
  }
}
const routeParts=(request:Request)=>{
  const parts=new URL(request.url).pathname.split('/').filter(Boolean)
  while(parts.length&&['functions','v1','booking-api'].includes(parts[0]))parts.shift()
  return parts
}
const authClient=(request:Request)=>createClient(supabaseUrl,supabaseAnonKey,{
  global:{headers:{Authorization:request.headers.get('authorization') || `Bearer ${supabaseAnonKey}`}},
  auth:{persistSession:false}
})
const getBearerToken=(request:Request)=>{
  const header=normalizeText(request.headers.get('authorization'))
  if(!header)return ''
  const match=header.match(/^bearer\s+(.+)$/i)
  return normalizeText(match?.[1] ?? '')
}

const bootstrapInitialSkybookAdmin=async(user:Json)=>{
  const seededAdmins=await safeTableSelect<Json>(
    adminClient
      .from('app_users')
      .select('id,is_active')
      .eq('is_active',true)
      .limit(1),
    []
  )
  if(seededAdmins.length)return null
  const seededProfile={
    id:normalizeText(user.id),
    full_name:normalizeText(user.user_metadata?.full_name) || normalizeText(user.email) || 'SkyBook Admin',
    role:'super_admin',
    is_active:true,
    permissions:sanitizePermissionMap({})
  }
  const { data,error }=await adminClient
    .from('app_users')
    .upsert(seededProfile,{ onConflict:'id' })
    .select('id,full_name,role,is_active,permissions')
    .single()
  if(error){
    if(isUniqueViolation(error)){
      return safeMaybeSingle<Json>(
        adminClient
          .from('app_users')
          .select('id,full_name,role,is_active,permissions')
          .eq('id',normalizeText(user.id))
          .maybeSingle()
      )
    }
    throw new Error(String(error.message || 'Unable to bootstrap the first SkyBook admin user.'))
  }
  return data || null
}

const getRequestBrandCode=(request:Request, payload:Json={})=>{
  const headerBrand=normalizeText(request.headers.get('x-brand-code'))
  const queryBrand=normalizeText(new URL(request.url).searchParams.get('brand'))
  const bodyBrand=normalizeText(payload.brand_code)
  return bodyBrand || headerBrand || queryBrand || DEFAULT_BOOKING_BRAND
}

// The console's brand list. A retired brand is left out, so SkyBook never offers it.
const listBrands=async()=>{
  const brands=await safeTableSelect<Json>(adminClient.from('brands').select('*').order('sort_order',{ascending:true}),[])
  return (brands.length ? brands.map(brand=>mergeBrandProfile(brand)) : Object.values(DEFAULT_BRAND_DIRECTORY).map(brand=>mergeBrandProfile(brand)))
    .filter(brand=>!isRetiredBrand(brand.code))
}

const getBrandByCode=async(code:string)=>{
  const brand=await safeMaybeSingle<Json>(adminClient.from('brands').select('*').eq('code',code).maybeSingle())
  return mergeBrandProfile(brand || { code })
}

const normalizeBookingReference=value=>normalizeText(value).replace(/\s+/g,'-').replace(/[^A-Z0-9-]/gi,'').toUpperCase()
const normalizeReferencePrefix=(prefix='TT')=>normalizeBookingReference(prefix).replace(/-/g,'').slice(0,8)||'TT'
const formatReference=(prefix='TT')=>{
  const stamp=new Date().toISOString().slice(2,10).replace(/-/g,'')
  const entropy=crypto.randomUUID().replace(/-/g,'').slice(0,8).toUpperCase()
  return `${normalizeReferencePrefix(prefix)}-${stamp}-${entropy}`
}

const defaultEmailTemplates={
  // Sent instead of booking_received when the guest booked on a retired brand's
  // website (True Travel). {{previous_brand_name}} is that brand, {{brand_name}}
  // the one now looking after the booking.
  booking_received_merged:{
    subject:'Your {{previous_brand_name}} booking is in good hands with {{brand_name}} · {{booking_reference}}',
    body:'Hi {{customer_name}},\n\nThank you for booking with {{previous_brand_name}}.\n\nWe are delighted to share that {{previous_brand_name}} is joining our main company, {{brand_name}}. Your booking will be confirmed and looked after by the {{brand_name}} team, so from here on you will hear from us as {{brand_name}}.\n\nNothing changes for your trip: the same tours, the same experienced local guides and the same care in every detail. We have brought our teams together for one reason, to make your experience with us even smoother.\n\nYour booking request\nReference: {{booking_reference}}\nTour: {{service_name}}\nPreferred date: {{booking_date}}\n\nA consultant will be in touch shortly to confirm timing, pickup and payment. Please keep your reference handy.\n\nWarm regards,\nThe {{brand_name}} team\n{{brand_support_email}}\n{{brand_support_phone}}'
  },
  booking_received:{
    subject:'We received your booking request {{booking_reference}}',
    body:'Hi {{customer_name}},\n\nWe received your {{brand_name}} booking request for {{service_name}}.\nReference: {{booking_reference}}\nPreferred date: {{booking_date}}\n\nYour booking is under review by a {{brand_name}} consultant. A consultant will reach out shortly with the next steps.\n\n{{brand_name}}\n{{brand_support_email}}\n{{brand_support_phone}}'
  },
  true_travel_consultant_alert:{
    subject:'New True Travel reservation {{booking_reference}}',
    body:'A new True Travel reservation needs review.\n\nReference: {{booking_reference}}\nGuest: {{customer_name}}\nEmail: {{customer_email}}\nPhone: {{customer_phone}}\nService: {{service_name}}\nPreferred date: {{booking_date}}\nGuests: {{guest_count}}\nTotal: {{total_amount}}\nSource: {{booking_source}}\nCapture page: {{capture_page}}\nCreated via: {{created_via}}\nNotes: {{customer_notes}}\nCustom fields: {{custom_details}}\n\nOpen SkyBook and review this reservation before sending payment details.'
  },
  // Operations alert sent to the brand's bookings@ inbox on every new booking.
  // The key must stay 'consultant_alert' — that is the template_key the queued
  // email job carries, and an unmatched key silently falls back to the thin
  // guest-facing status_changed template.
  consultant_alert:{
    subject:'New {{brand_name}} booking {{booking_reference}} — {{customer_name}}',
    body:'A new {{brand_name}} booking needs review.\n\nBOOKING\nReference: {{booking_reference}}\nStatus: {{booking_status}}\nPayment status: {{payment_status}}\nService: {{service_name}}\nPreferred date: {{booking_date}}\nGuests: {{guest_count}}\nTotal: {{total_amount}}\n\nCLIENT\nName: {{customer_name}}\nEmail: {{customer_email}}\nPhone: {{customer_phone}}\n\nNotes: {{customer_notes}}\nCustom fields: {{custom_details}}\n\nORIGIN\nSource: {{booking_source}}\nCapture page: {{capture_page}}\nCreated via: {{created_via}}\n\nOpen SkyBook and review this booking before sending payment details.'
  },
  payment_request:{
    subject:'Payment request for {{booking_reference}}',
    body:'Hi {{customer_name}},\n\nYour reservation for {{service_name}} has been reviewed.\nReference: {{booking_reference}}\nDate: {{booking_date}}\nTotal due: {{total_amount}}\n\nPlease use your booking reference when making payment. Reply to this message if you need help.\n\n{{brand_name}}\n{{brand_support_email}}\n{{brand_support_phone}}'
  },
  booking_confirmed:{
    subject:'Your booking {{booking_reference}} is confirmed',
    body:'Hi {{customer_name}},\n\nYour booking for {{service_name}} is confirmed.\nReference: {{booking_reference}}\nDate: {{booking_date}}\nTotal: {{total_amount}}\nPayment status: {{payment_status}}\n\nWe look forward to welcoming you.\n\n{{brand_name}}\n{{brand_support_email}}\n{{brand_support_phone}}'
  },
  payment_received:{
    subject:'Payment received for {{booking_reference}}',
    body:'Hi {{customer_name}},\n\nWe received your payment for {{service_name}}.\nReference: {{booking_reference}}\nTotal: {{total_amount}}\nPayment status: {{payment_status}}\n\nThank you.\n\n{{brand_name}}\n{{brand_support_email}}\n{{brand_support_phone}}'
  },
  cancellation_refund:{
    subject:'Update for {{booking_reference}}',
    body:'Hi {{customer_name}},\n\nThere is an update for your booking {{booking_reference}} for {{service_name}}.\nDate: {{booking_date}}\nTotal: {{total_amount}}\n\nIf a refund applies, our team will confirm the next steps with you shortly.\n\n{{brand_name}}\n{{brand_support_email}}\n{{brand_support_phone}}'
  },
  status_changed:{
    subject:'Booking update for {{booking_reference}}',
    body:'Hi {{customer_name}},\n\nYour booking status changed.\nReference: {{booking_reference}}\nService: {{service_name}}\nDate: {{booking_date}}\nTotal: {{total_amount}}\nPayment status: {{payment_status}}\n\n{{brand_name}}\n{{brand_support_email}}\n{{brand_support_phone}}'
  }
}

const renderTemplate=(template:string,variables:Record<string,unknown>)=>template.replace(/\{\{(.*?)\}\}/g,(_,token)=>{
  const key=String(token).trim()
  return key in variables ? String(variables[key]) : ''
})

const safeUuid=(value:unknown)=>normalizeText(value) || null

const addHours=(base:Date,hours:number)=>{
  const next=new Date(base)
  next.setHours(next.getHours()+hours)
  return next.toISOString()
}

const validateBookingTransition=(fromStatus:unknown,toStatus:unknown,paymentStatus:unknown)=>{
  const from=normalizeText(fromStatus) || 'pending'
  const to=normalizeText(toStatus) || from
  if(!to || to===from)return
  const allowed=BOOKING_STATUS_TRANSITIONS[from] || []
  if(!allowed.includes(to)){
    throw new Error(`Cannot move a booking from ${from.replace(/_/g,' ')} to ${to.replace(/_/g,' ')}.`)
  }
  if(to==='refunded' && !normalizeText(paymentStatus)){
    throw new Error('Refunded status requires a payment to have been recorded.')
  }
}

const getAuthenticatedAdmin=async(request:Request)=>{
  const accessToken=getBearerToken(request)
  if(!accessToken || accessToken===supabaseAnonKey){
    throw new Error('Authenticated admin user is required.')
  }
  const { data:{ user }, error:userError }=await adminClient.auth.getUser(accessToken)
  if(userError||!user)throw new Error('Authenticated admin user is required.')
  const { data:existingProfile,error:profileError }=await adminClient
    .from('app_users')
    .select('id,full_name,role,is_active,permissions')
    .eq('id',user.id)
    .maybeSingle()
  if(profileError)throw new Error('Unable to load SkyBook admin access.')
  const profile=existingProfile || await bootstrapInitialSkybookAdmin(user as unknown as Json)
  if(!profile?.is_active)throw new Error('Admin access is not configured for this user.')
  return {
    user,
    profile:{
      ...profile,
      username:resolveAuthUsername(user as unknown as Json),
      effective_permissions:resolveProfilePermissions(profile as unknown as Json)
    }
  }
}

const getSettingValue=async<T>(settingKey:string,fallback:T)=>{
  const { data }=await adminClient
    .from('settings')
    .select('setting_value')
    .eq('setting_group','booking')
    .eq('setting_key',settingKey)
    .maybeSingle()
  return (data?.setting_value as T) ?? fallback
}

const upsertBookingSetting=async(settingKey:string,value:unknown,isPublic=false)=>{
  const { error }=await adminClient.from('settings').upsert({
    setting_group:'booking',
    setting_key:settingKey,
    setting_value:value,
    is_public:isPublic
  },{onConflict:'setting_group,setting_key'})
  if(error)throw error
}

const normalizeFieldId=(value:unknown,fallback='')=>{
  const normalized=normalizeText(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g,'_')
    .replace(/^_+|_+$/g,'')
  return normalized || fallback
}

const normalizeBookingFieldOptions=(value:unknown)=>{
  const source=Array.isArray(value)
    ? value
    : normalizeText(value).split(/\r?\n|,/)
  return source.map((option,index)=>{
    const raw=typeof option==='object' && option ? option as Json : { label:option, value:option }
    const label=normalizeText(raw.label || raw.value)
    const optionValue=normalizeText(raw.value || label)
    return {
      value:normalizeFieldId(optionValue,`option_${index+1}`),
      label:label || optionValue || `Option ${index+1}`
    }
  }).filter(option=>option.value&&option.label)
}

const normalizeBookingFieldDefinitions=(input:unknown)=>{
  const source=Array.isArray(input)
    ? input
    : (typeof input==='object' && input && Array.isArray((input as Json).fields) ? (input as Json).fields as unknown[] : [])
  const seen=new Set<string>()
  return source.map((item,index)=>{
    const field=typeof item==='object' && item ? item as Json : {}
    const label=normalizeText(field.label)
    const id=normalizeFieldId(field.id || field.key || label,`field_${index+1}`)
    const type=BOOKING_FORM_FIELD_TYPES.has(normalizeText(field.type).toLowerCase())
      ? normalizeText(field.type).toLowerCase()
      : 'text'
    const brandCodes=Array.isArray(field.brand_codes)
      ? field.brand_codes.map(value=>normalizeFieldId(value)).filter(Boolean)
      : []
    const options=type==='select' ? normalizeBookingFieldOptions(field.options) : []
    return {
      id,
      label:label || displayLabel(id),
      type,
      required:Boolean(field.required),
      placeholder:normalizeText(field.placeholder),
      help_text:normalizeText(field.help_text || field.helper),
      brand_codes:brandCodes,
      options,
      sort_order:Number(field.sort_order ?? index),
      is_active:field.is_active===undefined ? true : Boolean(field.is_active)
    }
  }).filter(field=>{
    if(!field.id||!field.label||seen.has(field.id))return false
    seen.add(field.id)
    return true
  }).sort((left,right)=>Number(left.sort_order||0)-Number(right.sort_order||0))
}

const bookingFieldAppliesToBrand=(field:Json,brandCode:string)=>{
  const brandCodes=Array.isArray(field.brand_codes) ? field.brand_codes.map(value=>normalizeFieldId(value)).filter(Boolean) : []
  return !brandCodes.length || brandCodes.includes(normalizeFieldId(brandCode))
}

const getBookingFormFields=async(brandCode='',{publicOnly=true}={})=>{
  const fields=normalizeBookingFieldDefinitions(await getSettingValue('booking_fields',DEFAULT_BOOKING_FORM_FIELDS))
  return fields.filter(field=>{
    if(publicOnly && field.is_active===false)return false
    return bookingFieldAppliesToBrand(field,brandCode)
  })
}

const isEmptyCustomFieldValue=(value:unknown)=>{
  if(typeof value==='boolean')return value!==true
  if(Array.isArray(value))return value.length===0
  return normalizeText(value)===''
}

const validateCustomBookingFields=async(brandCode:string,metadata:Json,shouldValidate=false)=>{
  if(!shouldValidate)return
  const fields=await getBookingFormFields(brandCode,{publicOnly:true})
  const customValues=normalizeJsonRecord(metadata.custom_fields)
  for(const field of fields){
    if(field.required && isEmptyCustomFieldValue(customValues[field.id as string])){
      throw new Error(`${field.label} is required.`)
    }
  }
}

const safeTableSelect=async<T>(query:Promise<any>,fallback:T[]=[] as T[])=>{
  const { data,error }=await query
  if(error){
    const code=String(error.code || '')
    if(['42P01','42703','PGRST205'].includes(code))return fallback
    throw new Error(String(error.message || 'Database query failed.'))
  }
  return data || fallback
}

const safeMaybeSingle=async<T>(query:Promise<any>,fallback:T | null=null)=>{
  const { data,error }=await query
  if(error){
    const code=String(error.code || '')
    if(['42P01','42703','PGRST116','PGRST205'].includes(code))return fallback
    throw new Error(String(error.message || 'Database query failed.'))
  }
  return data ?? fallback
}

const isUniqueViolation=(error:unknown)=>String((error as { code?:unknown } | null)?.code || '')==='23505'

const bookingReferenceExists=async(reference:string)=>{
  if(!reference)return false
  const existing=await safeMaybeSingle<Json>(
    adminClient.from('bookings').select('id').eq('reference',reference).maybeSingle()
  )
  return Boolean(existing?.id)
}

const createUniqueBookingReference=async(prefix='TT')=>{
  for(let attempt=0;attempt<12;attempt+=1){
    const reference=formatReference(prefix)
    if(!(await bookingReferenceExists(reference)))return reference
  }
  throw new Error('Unable to generate a unique booking reference. Please try again.')
}

const encodeUtf8=(value:string)=>new TextEncoder().encode(value)
const toHex=(bytes:ArrayBuffer)=>Array.from(new Uint8Array(bytes)).map(value=>value.toString(16).padStart(2,'0')).join('')
const hashToken=async(value:string)=>toHex(await crypto.subtle.digest('SHA-256',encodeUtf8(value)))
const generatePortalToken=()=>`${crypto.randomUUID().replace(/-/g,'')}${crypto.randomUUID().replace(/-/g,'').slice(0,8)}`
const checksumBytes=async(bytes:Uint8Array)=>toHex(await crypto.subtle.digest('SHA-256',bytes))

const recordHealthEvent=async(payload:Json)=>{
  const { error }=await adminClient.from('system_health_events').insert({
    event_type:normalizeText(payload.event_type) || 'system',
    severity:normalizeText(payload.severity) || 'warning',
    status:normalizeText(payload.status) || 'open',
    source:normalizeText(payload.source) || 'booking-api',
    summary:normalizeText(payload.summary) || 'SkyBook system event',
    detail:normalizeText(payload.detail) || null,
    related_job_id:safeUuid(payload.related_job_id),
    related_booking_id:safeUuid(payload.related_booking_id),
    related_payment_id:safeUuid(payload.related_payment_id),
    related_webhook_endpoint_id:safeUuid(payload.related_webhook_endpoint_id),
    metadata:typeof payload.metadata==='object' && payload.metadata ? payload.metadata : {}
  })
  if(error && !['42P01','PGRST205'].includes(String(error.code || '')))throw error
}

const enqueueSystemJob=async(payload:Json)=>{
  const insertPayload={
    job_type:normalizeText(payload.job_type) || 'generic',
    job_group:normalizeText(payload.job_group) || 'operations',
    status:normalizeText(payload.status) || 'queued',
    priority:normalizeText(payload.priority) || 'normal',
    run_at:payload.run_at || nowIso(),
    booking_id:safeUuid(payload.booking_id),
    customer_id:safeUuid(payload.customer_id),
    related_table:normalizeText(payload.related_table) || null,
    related_id:safeUuid(payload.related_id),
    max_attempts:Number(payload.max_attempts || 3),
    payload:typeof payload.payload==='object' && payload.payload ? payload.payload : {},
    result:typeof payload.result==='object' && payload.result ? payload.result : {},
    created_by:safeUuid(payload.created_by)
  }
  const { data,error }=await adminClient.from('system_jobs').insert(insertPayload).select().single()
  if(error && !['42P01','PGRST205'].includes(String(error.code || '')))throw error
  return data || null
}

const updateSystemJob=async(jobId:string,payload:Json)=>{
  const { data,error }=await adminClient.from('system_jobs').update(payload).eq('id',jobId).select().single()
  if(error && !['42P01','PGRST205'].includes(String(error.code || '')))throw error
  return data || null
}

const createSignedDocumentUrl=async(storageBucket:string,storagePath:string,expiresIn=3600)=>{
  const bucket=normalizeText(storageBucket) || DOCUMENT_BUCKET
  const path=normalizeText(storagePath)
  if(!path)return null
  const { data,error }=await adminClient.storage.from(bucket).createSignedUrl(path,expiresIn)
  if(error){
    await recordHealthEvent({
      event_type:'document_storage',
      severity:'error',
      source:'booking-api',
      summary:'Document signed URL generation failed',
      detail:String(error.message || 'Unable to create signed URL.'),
      metadata:{ bucket, path }
    })
    return null
  }
  return data?.signedUrl || null
}

const createSignedMemoryUrl=async(storagePath:string,expiresIn=3600)=>{
  const path=normalizeText(storagePath)
  if(!path)return null
  const { data,error }=await adminClient.storage.from(MEMORY_BUCKET).createSignedUrl(path,expiresIn)
  if(error){
    await recordHealthEvent({
      event_type:'memory_storage',
      severity:'error',
      source:'booking-api',
      summary:'Tour memory signed URL generation failed',
      detail:String(error.message || 'Unable to create memory image link.'),
      metadata:{ bucket:MEMORY_BUCKET, path }
    })
    return null
  }
  return data?.signedUrl || null
}

const getBrandDocumentPalette=(brandCode:string)=>normalizeText(brandCode)==='iventure'
  ? {
      accent:rgb(0.82,0.54,0.14),
      accentSoft:rgb(0.97,0.92,0.8),
      ink:rgb(0.12,0.11,0.1),
      muted:rgb(0.42,0.34,0.24)
    }
  : {
      accent:rgb(0.09,0.23,0.36),
      accentSoft:rgb(0.89,0.95,0.98),
      ink:rgb(0.09,0.13,0.19),
      muted:rgb(0.4,0.5,0.58)
    }

const fetchBrandLogoAsset=async(brand:Json={})=>{
  const logoUrl=normalizeText(brand.logo_url)
  if(!logoUrl)return null
  try{
    const response=await fetch(logoUrl)
    if(!response.ok)return null
    const bytes=new Uint8Array(await response.arrayBuffer())
    if(!bytes.byteLength)return null
    const mimeType=normalizeText(response.headers.get('content-type')).toLowerCase()
    return { bytes, format:mimeType.includes('png') ? 'png' : 'jpg' }
  }catch{
    return null
  }
}

const sanitizeFileName=(value:unknown,fallback='tour-memory')=>{
  const raw=normalizeText(value) || fallback
  const clean=raw.replace(/[^a-zA-Z0-9._-]+/g,'-').replace(/^-+|-+$/g,'')
  return clean || fallback
}

const decodeBase64File=(value:unknown)=>{
  const raw=normalizeText(value)
  if(!raw)return new Uint8Array()
  const payload=raw.includes(',') ? raw.split(',').pop() || '' : raw
  return Uint8Array.from(atob(payload),char=>char.charCodeAt(0))
}

const normalizeMemoryReference=(value:unknown)=>normalizeBookingReference(value)

const fetchMemoryBookingByReference=async(referenceInput:unknown,brandCodeInput='')=>{
  const reference=normalizeMemoryReference(referenceInput)
  if(!reference)throw new Error('Booking reference is required.')
  const booking=await safeMaybeSingle<Json>(
    adminClient
      .from('bookings')
      .select('id,reference,brand_code,status,preferred_date,quantity,customers(full_name,email),services(name,slug)')
      .eq('reference',reference)
      .maybeSingle()
  )
  if(!booking)throw new Error('No memories found for that reference yet.')
  const requestedBrand=normalizeText(brandCodeInput)
  // A retired brand's site also finds the bookings its successor now handles.
  if(requestedBrand && ![requestedBrand,successorBrand(requestedBrand)].includes(normalizeText(booking.brand_code))){
    throw new Error('No memories found for that reference yet.')
  }
  return booking
}

const fetchMemoryBookingByDate=async(dateInput:unknown,brandCodeInput='')=>{
  const date=normalizeText(dateInput)
  if(!date)throw new Error('Tour date is required.')
  const {data,error}=await adminClient
    .from('bookings')
    .select('id,reference,brand_code,status,preferred_date,quantity,customers!inner(full_name,email),services(name,slug)')
    .eq('preferred_date',date)
    .limit(1)
    .maybeSingle()
  if(error)throw error
  const booking=data as Json|null
  if(!booking)throw new Error('No memories found for that date. Please check the date and try again.')
  const requestedBrand=normalizeText(brandCodeInput)
  if(requestedBrand && ![requestedBrand,successorBrand(requestedBrand)].includes(normalizeText(booking.brand_code))){
    throw new Error('No memories found for that date. Please check the date and try again.')
  }
  return booking
}

const decorateMemoryRows=async(rows:Json[])=>Promise.all(rows.map(async row=>({
  id:row.id,
  booking_reference:row.booking_reference,
  title:normalizeText(row.title) || normalizeText(row.file_name) || 'Tour memory',
  caption:normalizeText(row.caption),
  file_name:row.file_name,
  mime_type:row.mime_type,
  byte_size:row.byte_size,
  sort_order:row.sort_order,
  created_at:row.created_at,
  signed_url:await createSignedMemoryUrl(normalizeText(row.storage_path)),
  download_name:sanitizeFileName(row.file_name,`tour-memory-${normalizeText(row.booking_reference)}`)
})))

const listTourMemories=async(payload:Json,brandCode:string)=>{
  const booking=payload.date
    ? await fetchMemoryBookingByDate(payload.date,brandCode)
    : await fetchMemoryBookingByReference(payload.reference,brandCode)
  const rows=await safeTableSelect<Json>(
    adminClient
      .from('booking_memories')
      .select('*')
      .eq('booking_id',String(booking.id))
      .eq('is_active',true)
      .order('sort_order',{ascending:true})
      .order('created_at',{ascending:true}),
    []
  )
  if(!rows.length)throw new Error('No memories have been uploaded for your tour yet. Please check back soon or contact us.')
  return {
    booking:{
      reference:booking.reference,
      brand_code:booking.brand_code,
      preferred_date:booking.preferred_date,
      quantity:booking.quantity,
      customer_name:normalizeText((booking.customers as Json | null)?.full_name),
      service_name:normalizeText((booking.services as Json | null)?.name)
    },
    memories:await decorateMemoryRows(rows)
  }
}

const createTourMemoryUpload=async(payload:Json,userId:string)=>{
  const booking=normalizeText(payload.booking_id)
    ? await safeMaybeSingle<Json>(
        adminClient
          .from('bookings')
          .select('id,reference,brand_code,status')
          .eq('id',normalizeText(payload.booking_id))
          .maybeSingle()
      )
    : await fetchMemoryBookingByReference(payload.reference)
  if(!booking?.id)throw new Error('Booking not found for that reference.')
  if(normalizeText(booking.status)!=='finalised')throw new Error('Tour memories can only be uploaded after the booking is finalised.')
  const files=Array.isArray(payload.files) ? payload.files as Json[] : []
  if(!files.length)throw new Error('Choose at least one image to upload.')
  const reference=normalizeMemoryReference(booking.reference)
  const brandCode=normalizeText(booking.brand_code) || 'true-travel'
  const existingRows=await safeTableSelect<Json>(
    adminClient.from('booking_memories').select('id').eq('booking_id',String(booking.id)),
    []
  )
  const uploaded:Json[]=[]
  for(const [index,file] of files.entries()){
    const fileName=sanitizeFileName(file.file_name,`memory-${index+1}.jpg`)
    const mimeType=normalizeText(file.mime_type) || 'image/jpeg'
    if(!MEMORY_MIME_TYPES.has(mimeType)){
      throw new Error(`${fileName} is not a supported image type.`)
    }
    const fileBytes=decodeBase64File(file.file_content_base64)
    if(!fileBytes.byteLength)throw new Error(`${fileName} is empty.`)
    if(fileBytes.byteLength>20*1024*1024)throw new Error(`${fileName} is larger than the 20MB image limit.`)
    const storagePath=`memories/${brandCode}/${reference}/${Date.now()}-${index+1}-${fileName}`
    const upload=await adminClient.storage.from(MEMORY_BUCKET).upload(storagePath,fileBytes,{
      contentType:mimeType,
      upsert:false
    })
    if(upload.error)throw new Error(String(upload.error.message || `Unable to upload ${fileName}.`))
    const memory=await safeMaybeSingle<Json>(
      adminClient
        .from('booking_memories')
        .insert({
          booking_id:String(booking.id),
          booking_reference:reference,
          brand_code:brandCode,
          title:normalizeText(file.title) || normalizeText(payload.title) || null,
          caption:normalizeText(file.caption) || normalizeText(payload.caption),
          file_name:fileName,
          storage_bucket:MEMORY_BUCKET,
          storage_path:storagePath,
          mime_type:mimeType,
          byte_size:fileBytes.byteLength,
          sort_order:existingRows.length+index+1,
          metadata:{
            original_name:normalizeText(file.original_name) || fileName,
            uploaded_from:'skybook-admin'
          },
          uploaded_by:safeUuid(userId)
        })
        .select()
        .single()
    )
    if(memory)uploaded.push(memory)
  }
  const currentStatus=normalizeText(booking.status) || 'pending'
  await insertStatusHistory(String(booking.id),currentStatus,currentStatus,`${uploaded.length} tour memor${uploaded.length===1 ? 'y' : 'ies'} uploaded`,'admin:' + userId,userId)
  return {
    success:true,
    memories:await decorateMemoryRows(uploaded)
  }
}

const buildDocumentPdfBytes=async(booking:Json,documentType:string,context:Json={})=>{
  const pdf=await PDFDocument.create()
  const page=pdf.addPage([595.28,841.89])
  const font=await pdf.embedFont(StandardFonts.Helvetica)
  const bold=await pdf.embedFont(StandardFonts.HelveticaBold)
  const brandCode=normalizeText(context.brand_code || booking.brand_code || 'true-travel') || 'true-travel'
  const brandProfile=mergeBrandProfile(typeof context.brand==='object' && context.brand && !Array.isArray(context.brand) ? context.brand as Json : { code:brandCode, name:context.brand_name })
  const brandName=normalizeText(context.brand_name || brandProfile.name) || 'SkyBook'
  const palette=getBrandDocumentPalette(brandCode)
  const logoAsset=await fetchBrandLogoAsset(brandProfile)
  let embeddedLogo:any=null
  if(logoAsset){
    try{embeddedLogo=logoAsset.format==='png' ? await pdf.embedPng(logoAsset.bytes) : await pdf.embedJpg(logoAsset.bytes)}catch{embeddedLogo=null}
  }
  const currency=normalizeText(booking.currency_code || booking.currency || 'NAD')
  const totalAmount=Number(context.invoice_total || booking.total_amount || 0)
  const balanceAmount=Number(context.balance_amount ?? (Number(booking.amount_due_now||0)+Number(booking.amount_due_later||0)))
  const paymentsReceived=Number(context.payments_received || 0)
  const invoiceNumber=normalizeText(context.document_number) || normalizeText(booking.reference)
  const guestName=normalizeText(context.customer_name || booking.customer_name)
  const guestEmail=normalizeText(context.customer_email || '')
  const guestPhone=normalizeText(context.customer_phone || '')
  const serviceName=normalizeText(context.service_name || booking.service_name)
  const preferredDate=normalizeText(String(booking.preferred_date || 'TBC'))
  const bookingStatus=normalizeText(String(booking.status || 'pending')).replace(/_/g,' ')
  const paymentStatus=normalizeText(String(booking.payment_status || 'pending')).replace(/_/g,' ')
  const adultQty=Number(booking.adult_quantity||0)
  const childQty=Number(booking.child_quantity||0)
  const pax=adultQty+childQty||Number(booking.quantity||1)
  const paxLabel=adultQty+childQty>0 ? `${pax} (${adultQty} adult${adultQty!==1?'s':''}, ${childQty} child${childQty!==1?'ren':''})` : String(pax)
  const today=new Date().toLocaleDateString('en-NA',{day:'2-digit',month:'long',year:'numeric'})
  const fmtAmt=(n:number)=>`${currency} ${Number(n||0).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})}`
  const white=rgb(1,1,1)
  const lightGray=rgb(0.96,0.96,0.96)
  const midGray=rgb(0.80,0.80,0.80)
  const darkInk=rgb(0.09,0.09,0.11)
  const W=595.28
  const ML=40
  const usable=W-ML*2

  // ── HEADER BAR ────────────────────────────────────────────────────────────
  const hdrH=62,hdrY=841.89-hdrH
  page.drawRectangle({x:0,y:hdrY,width:W,height:hdrH,color:palette.accent})
  if(embeddedLogo){
    const maxH=46,scale=Math.min(maxH/embeddedLogo.height,88/embeddedLogo.width)
    const dims=embeddedLogo.scale(scale)
    page.drawImage(embeddedLogo,{x:ML,y:hdrY+(hdrH-dims.height)/2,width:dims.width,height:dims.height})
  }else{
    page.drawText(brandName,{x:ML,y:hdrY+22,size:16,font:bold,color:white})
  }
  const docLabel=documentType==='guest_invoice' ? 'guest invoice' : displayLabel(documentType)
  page.drawText(docLabel,{x:W-ML-148,y:hdrY+32,size:15,font:bold,color:white})
  page.drawText('Prepared in SkyBook',{x:W-ML-148,y:hdrY+14,size:9,font,color:rgb(0.93,0.95,0.97)})

  // ── BRAND STRIP ───────────────────────────────────────────────────────────
  const stpH=28,stpY=hdrY-stpH
  page.drawRectangle({x:ML-16,y:stpY,width:usable+32,height:stpH,color:palette.accentSoft})
  page.drawText(brandName,{x:ML,y:stpY+9,size:12,font:bold,color:palette.accent})
  const compLine=normalizeText(brandProfile.document_company_line)||''
  if(compLine)page.drawText(compLine,{x:ML+112,y:stpY+9,size:10,font,color:palette.muted,maxWidth:310})

  // ── HEADING + INVOICE NUMBER BLOCK ────────────────────────────────────────
  const hY=stpY-38
  page.drawText(`${brandName} ${docLabel}`,{x:ML,y:hY,size:20,font:bold,color:darkInk,maxWidth:290})
  const invX=W-ML-172
  page.drawText('INVOICE NUMBER',{x:invX,y:hY+2,size:8,font:bold,color:palette.muted})
  page.drawText(invoiceNumber,{x:invX,y:hY-15,size:12,font:bold,color:darkInk,maxWidth:168})
  page.drawText(today,{x:invX,y:hY-31,size:10,font,color:palette.muted})

  // ── DIVIDER ───────────────────────────────────────────────────────────────
  const div1Y=hY-46
  page.drawLine({start:{x:ML,y:div1Y},end:{x:W-ML,y:div1Y},thickness:0.5,color:midGray})

  // ── TWO-COLUMN DETAIL SECTION ─────────────────────────────────────────────
  const infoY=div1Y-14
  const col2X=W/2+8

  // Left — Bill To
  page.drawText('BILL TO',{x:ML,y:infoY,size:8,font:bold,color:palette.muted})
  page.drawText(guestName||'—',{x:ML,y:infoY-17,size:13,font:bold,color:darkInk,maxWidth:215})
  let lY=infoY-33
  if(guestEmail){page.drawText(guestEmail,{x:ML,y:lY,size:10,font,color:palette.ink,maxWidth:215});lY-=14}
  if(guestPhone){page.drawText(guestPhone,{x:ML,y:lY,size:10,font,color:palette.ink,maxWidth:215});lY-=14}

  // Right — Booking Details
  page.drawText('BOOKING DETAILS',{x:col2X,y:infoY,size:8,font:bold,color:palette.muted})
  const detailRows=[['Reference',normalizeText(booking.reference)],['Service',serviceName],['Tour Date',preferredDate],['Guests',paxLabel],['Status',bookingStatus],['Payment',paymentStatus]]
  let rY=infoY-17
  for(const [lbl,val] of detailRows){
    page.drawText(`${lbl}:`,{x:col2X,y:rY,size:9,font:bold,color:palette.muted,maxWidth:108})
    page.drawText(val,{x:col2X+118,y:rY,size:10,font,color:darkInk,maxWidth:148})
    rY-=16
  }

  // ── LINE ITEMS TABLE ──────────────────────────────────────────────────────
  const tblTopY=Math.min(lY,rY)-16
  page.drawLine({start:{x:ML,y:tblTopY+4},end:{x:W-ML,y:tblTopY+4},thickness:0.5,color:midGray})
  const tblY=tblTopY-14
  const colPax=ML+338,colAmt=ML+428

  // Header
  page.drawRectangle({x:ML,y:tblY-20,width:usable,height:28,color:darkInk})
  page.drawText('DESCRIPTION',{x:ML+12,y:tblY-8,size:9,font:bold,color:white})
  page.drawText('GUESTS',{x:colPax,y:tblY-8,size:9,font:bold,color:white})
  page.drawText('AMOUNT',{x:colAmt,y:tblY-8,size:9,font:bold,color:white})

  // Service row
  const svcY=tblY-46
  page.drawRectangle({x:ML,y:svcY-10,width:usable,height:28,color:lightGray})
  page.drawText(serviceName,{x:ML+12,y:svcY+4,size:11,font,color:darkInk,maxWidth:295})
  page.drawText(String(pax),{x:colPax,y:svcY+4,size:11,font,color:darkInk})
  page.drawText(fmtAmt(totalAmount),{x:colAmt,y:svcY+4,size:11,font:bold,color:darkInk,maxWidth:95})

  // Discount row
  let afterTbl=svcY-24
  const discountAmount=Number(context.discount_amount||0)
  if(discountAmount>0){
    page.drawText('Discount',{x:ML+12,y:afterTbl-4,size:10,font,color:palette.muted})
    page.drawText(`-${fmtAmt(discountAmount)}`,{x:colAmt,y:afterTbl-4,size:10,font,color:palette.muted,maxWidth:95})
    afterTbl-=20
  }

  // Total row
  page.drawLine({start:{x:ML,y:afterTbl+10},end:{x:W-ML,y:afterTbl+10},thickness:1,color:palette.accent})
  page.drawRectangle({x:ML,y:afterTbl-18,width:usable,height:28,color:palette.accentSoft})
  page.drawText('INVOICE TOTAL',{x:ML+12,y:afterTbl-4,size:10,font:bold,color:palette.ink})
  page.drawText(fmtAmt(totalAmount),{x:colAmt,y:afterTbl-4,size:13,font:bold,color:palette.accent,maxWidth:95})

  // ── BALANCE SECTION ───────────────────────────────────────────────────────
  const balY=afterTbl-50
  page.drawLine({start:{x:col2X,y:balY+30},end:{x:W-ML,y:balY+30},thickness:0.5,color:midGray})
  page.drawText('Payments Received',{x:col2X,y:balY+14,size:10,font,color:palette.muted})
  page.drawText(fmtAmt(paymentsReceived),{x:W-ML-98,y:balY+14,size:10,font,color:palette.muted,maxWidth:94})
  page.drawText('Balance Due',{x:col2X,y:balY,size:12,font:bold,color:darkInk})
  page.drawText(fmtAmt(balanceAmount),{x:W-ML-98,y:balY,size:13,font:bold,color:palette.accent,maxWidth:94})

  // ── PAYMENT INSTRUCTIONS BOX ──────────────────────────────────────────────
  const noteY=balY-46
  const bankingNote=normalizeText(brandProfile.document_banking_line)||'Banking details will be provided by your reservations consultant. Please quote your booking reference when making payment.'
  page.drawRectangle({x:ML,y:noteY-32,width:usable,height:50,color:lightGray})
  page.drawText('Payment Instructions',{x:ML+12,y:noteY+4,size:9,font:bold,color:palette.muted})
  page.drawText(bankingNote,{x:ML+12,y:noteY-10,size:9,font,color:palette.muted,maxWidth:usable-24})

  // Custom field notes (if any)
  const extraNotes=normalizeText(context.notes)
  if(extraNotes){
    const noteLines=extraNotes.split('\n').filter(Boolean)
    let ny=noteY-58
    for(const line of noteLines){
      page.drawText(line,{x:ML,y:ny,size:9,font,color:palette.muted,maxWidth:usable})
      ny-=14
    }
  }

  // ── FOOTER BAR ────────────────────────────────────────────────────────────
  page.drawRectangle({x:0,y:0,width:W,height:40,color:palette.accent})
  const supportLine=normalizeText(brandProfile.document_support_line||brandProfile.support_email||'')
  const websiteUrl=normalizeText(brandProfile.website_url)
  const locationLine=normalizeText(brandProfile.document_footer)
  const footerText=[supportLine,websiteUrl,locationLine].filter(Boolean).join('  ·  ')
  if(footerText)page.drawText(footerText,{x:ML,y:14,size:9,font,color:rgb(0.95,0.97,0.99),maxWidth:usable})

  return new Uint8Array(await pdf.save())
}

const fetchBookingDocumentContext=async(bookingId:string)=>{
  const booking=await safeMaybeSingle<Json>(
    adminClient
      .from('bookings')
      .select('id,reference,brand_code,status,payment_status,preferred_date,total_amount,currency_code,customer_id,service_id,quantity,adult_quantity,child_quantity,infant_quantity,amount_due_now,amount_due_later,metadata,customers(full_name,email,phone),services(name,slug)')
      .eq('id',bookingId)
      .maybeSingle()
  )
  if(!booking)throw new Error('Booking not found.')
  const brand=await getBrandByCode(normalizeText(booking.brand_code) || 'true-travel')
  const bookingMetadata=normalizeJsonRecord(booking.metadata)
  const customerSnapshot=normalizeJsonRecord(bookingMetadata.customer_snapshot)
  return {
    booking,
    brand,
    customer_name:normalizeText(customerSnapshot.full_name) || normalizeText((booking.customers as Json | null)?.full_name),
    customer_email:realEmail(normalizeText(customerSnapshot.email) || normalizeText((booking.customers as Json | null)?.email)),
    customer_phone:normalizeText(customerSnapshot.phone) || normalizeText((booking.customers as Json | null)?.phone),
    service_name:normalizeText((booking.services as Json | null)?.name)
  }
}

const createStoredBookingDocument=async(payload:Json,userId:string)=>{
  const bookingId=normalizeText(payload.booking_id)
  if(!bookingId)throw new Error('Booking is required to generate a stored document.')
  const { booking, brand, customer_name, customer_email, service_name }=await fetchBookingDocumentContext(bookingId)
  const documentType=normalizeText(payload.document_type) || 'guest_invoice'
  const existingDocument=await safeMaybeSingle<Json>(
    adminClient
      .from('booking_documents')
      .select('*')
      .eq('booking_id',bookingId)
      .eq('document_type',documentType)
      .order('generated_at',{ascending:false})
      .limit(1)
      .maybeSingle()
  )
  const documentTitle=normalizeText(payload.title) || `${normalizeText(brand.name)} ${displayLabel(documentType)}`
  let linkedInvoice:Json | null=null
  if(documentType==='guest_invoice'){
    await syncInvoiceForBooking(bookingId)
    linkedInvoice=await safeMaybeSingle<Json>(adminClient.from('invoices').select('*').eq('booking_id',bookingId).maybeSingle())
  }
  const documentNumber=normalizeText(payload.document_number) || normalizeText(linkedInvoice?.invoice_number) || `${documentType.slice(0,3).toUpperCase()}-${normalizeText(booking.reference)}`
  const bookingDocument=existingDocument?.id
    ? await safeMaybeSingle<Json>(
        adminClient
          .from('booking_documents')
            .update({
              title:documentTitle,
              document_number:documentNumber,
              status:'generated',
              generated_at:nowIso(),
              metadata:{ ...(existingDocument.metadata || {}), generated_in:'skybook-storage', brand_code:normalizeText(brand.code || booking.brand_code) }
            })
          .eq('id',existingDocument.id)
          .select()
          .single()
      )
    : await safeMaybeSingle<Json>(
        adminClient
          .from('booking_documents')
          .insert({
            booking_id:bookingId,
            document_type:documentType,
              title:documentTitle,
              document_number:documentNumber,
              status:'generated',
              generated_at:nowIso(),
              metadata:{ generated_in:'skybook-storage', brand_code:normalizeText(brand.code || booking.brand_code) },
              created_by:safeUuid(userId)
            })
          .select()
          .single()
      )
  if(!bookingDocument?.id)throw new Error('Unable to create booking document record.')
  const existingVersions=await safeTableSelect<Json>(
    adminClient.from('booking_document_versions').select('id,version_number').eq('booking_document_id',String(bookingDocument.id)).order('version_number',{ascending:false}),
    []
  )
  const nextVersion=(Number(existingVersions[0]?.version_number || 0) + 1)
  const fileName=`${normalizeText(booking.reference).replace(/[^A-Z0-9-]/gi,'').toUpperCase()}-${documentType}-v${String(nextVersion).padStart(2,'0')}.pdf`
  const storagePath=`bookings/${bookingId}/${documentType}/v${nextVersion}/${fileName}`
  const bookingMetadata=normalizeJsonRecord(booking.metadata)
  const payloadMetadata=normalizeJsonRecord(payload.metadata)
  const customValues=normalizeJsonRecord(bookingMetadata.custom_fields)
  const customFieldLines=(await getBookingFormFields(normalizeText(brand.code || booking.brand_code),{publicOnly:true}))
    .map(field=>{
      const value=customValues[field.id as string]
      if(value===undefined||value===''||value===false)return ''
      return `${field.label}: ${value===true ? 'Yes' : value}`
    })
    .filter(Boolean)
  const invoiceTotal=Number(linkedInvoice?.total_amount || booking.total_amount || 0)
  const invoiceBalance=Number(linkedInvoice?.balance_amount ?? (Number(booking.amount_due_now||0)+Number(booking.amount_due_later||0)))
  const paymentsReceived=Math.max(0,invoiceTotal-invoiceBalance)
  const { customer_phone }=await fetchBookingDocumentContext(bookingId)
  const pdfBytes=await buildDocumentPdfBytes(booking,documentType,{
    brand_code:normalizeText(brand.code || booking.brand_code) || 'true-travel',
    brand,
    brand_name:normalizeText(brand.name),
    customer_name,
    customer_email,
    customer_phone,
    service_name,
    document_number:documentNumber,
    invoice_total:invoiceTotal,
    balance_amount:invoiceBalance,
    payments_received:paymentsReceived,
    summary:normalizeText(payload.summary) || `${displayLabel(documentType)} prepared for ${normalizeText(brand.name)} booking operations.`,
    notes:[
      normalizeText(payload.notes) || normalizeText(payloadMetadata.notes),
      ...customFieldLines
    ].filter(Boolean).join('\n')
  })
  const uploadResult=await adminClient.storage.from(DOCUMENT_BUCKET).upload(storagePath,pdfBytes,{
    contentType:'application/pdf',
    upsert:true
  })
  if(uploadResult.error){
    await recordHealthEvent({
      event_type:'document_storage',
      severity:'critical',
      source:'booking-api',
      summary:'Document upload failed',
      detail:String(uploadResult.error.message || 'Unable to store generated PDF.'),
      related_booking_id:bookingId,
      metadata:{ document_type:documentType, storage_path:storagePath }
    })
    throw new Error(String(uploadResult.error.message || 'Unable to store generated PDF document.'))
  }
  const checksum=await checksumBytes(pdfBytes)
  const version=await safeMaybeSingle<Json>(
    adminClient
      .from('booking_document_versions')
        .insert({
          booking_document_id:String(bookingDocument.id),
          booking_id:bookingId,
          version_number:nextVersion,
          file_name:fileName,
        storage_bucket:DOCUMENT_BUCKET,
        storage_path:storagePath,
        mime_type:'application/pdf',
        byte_size:pdfBytes.byteLength,
        checksum,
          metadata:{ ...(typeof payload.metadata==='object' && payload.metadata ? payload.metadata : {}), generated_in:'skybook-storage', brand_code:normalizeText(brand.code || booking.brand_code) },
          created_by:safeUuid(userId)
        })
      .select()
      .single()
  )
  const signedUrl=await createSignedDocumentUrl(DOCUMENT_BUCKET,storagePath)
  await adminClient.from('booking_documents').update({
    public_url:signedUrl,
    updated_at:nowIso(),
    metadata:{ ...(bookingDocument.metadata || {}), latest_storage_path:storagePath, latest_version_number:nextVersion }
  }).eq('id',bookingDocument.id)
  return {
    success:true,
    document:bookingDocument,
    version:{ ...version, signed_url:signedUrl }
  }
}

const getDocumentVersionSignedUrl=async(versionId:string)=>{
  const version=await safeMaybeSingle<Json>(adminClient.from('booking_document_versions').select('*').eq('id',versionId).maybeSingle())
  if(!version)throw new Error('Document version not found.')
  return {
    success:true,
    version:{ ...version, signed_url:await createSignedDocumentUrl(normalizeText(version.storage_bucket) || DOCUMENT_BUCKET,normalizeText(version.storage_path)) }
  }
}

const createPortalAccessSession=async(bookingId:string,userId:string | null,request:Request)=>{
  const booking=await safeMaybeSingle<Json>(adminClient.from('bookings').select('id,brand_code,customer_id').eq('id',bookingId).maybeSingle())
  if(!booking?.customer_id)throw new Error('Booking not found.')
  const portalSettings=await getSettingValue('portal',{
    enabled:true,
    allowBookingLookup:true,
    allowSelfServiceRequests:true,
    allowDocumentDownloads:true,
    sessionDurationHours:72,
    portalBaseUrl:'/portal.html'
  })
  const rawToken=generatePortalToken()
  const tokenHash=await hashToken(rawToken)
  const expiresAt=addHours(new Date(),Number((portalSettings as Json).sessionDurationHours || 72))
  const { data:session,error }=await adminClient.from('customer_portal_sessions').insert({
    booking_id:bookingId,
    customer_id:booking.customer_id,
    brand_code:normalizeText(booking.brand_code) || 'true-travel',
    purpose:'portal_access',
    status:'active',
    token_hash:tokenHash,
    expires_at:expiresAt,
    issued_by:safeUuid(userId),
    metadata:{ created_from:'skybook-admin' }
  }).select().single()
  if(error)throw error
  const origin=new URL(request.url)
  const configuredPath=normalizeText((portalSettings as Json).portalBaseUrl) || '/portal.html'
  const portalBase=configuredPath.startsWith('http')
    ? configuredPath
    : `${origin.protocol}//${origin.host}${configuredPath.startsWith('/') ? configuredPath : `/${configuredPath}`}`
  const url=`${portalBase}${portalBase.includes('?') ? '&' : '?'}token=${encodeURIComponent(rawToken)}`
  return { success:true, portal_session:session, portal_url:url }
}

const resolvePortalSessionContext=async(rawToken:string)=>{
  const tokenHash=await hashToken(rawToken)
  const session=await safeMaybeSingle<Json>(
    adminClient
      .from('customer_portal_sessions')
      .select('*')
      .eq('token_hash',tokenHash)
      .in('status',['active','used'])
      .maybeSingle()
  )
  if(!session)throw new Error('Portal link is invalid or has expired.')
  const expiresAt=parseDateValue(normalizeText(session.expires_at))
  if(!expiresAt || expiresAt < new Date()){
    await adminClient.from('customer_portal_sessions').update({ status:'expired' }).eq('id',session.id)
    throw new Error('Portal link has expired.')
  }
  const accessedAt=nowIso()
  const nextStatus=normalizeText(session.status)==='active' ? 'used' : normalizeText(session.status) || 'used'
  await adminClient.from('customer_portal_sessions').update({
    last_accessed_at:accessedAt,
    status:nextStatus
  }).eq('id',session.id)
  const resolvedSession={...session,last_accessed_at:accessedAt,status:nextStatus}
  const bookingContext=await fetchBookingDocumentContext(String(session.booking_id))
  const requests=await safeTableSelect<Json>(adminClient.from('booking_portal_requests').select('*').eq('booking_id',String(session.booking_id)).order('created_at',{ascending:false}),[])
  const documents=await safeTableSelect<Json>(adminClient.from('booking_documents').select('*').eq('booking_id',String(session.booking_id)).order('generated_at',{ascending:false}),[])
  const versions=await safeTableSelect<Json>(adminClient.from('booking_document_versions').select('*').eq('booking_id',String(session.booking_id)).order('created_at',{ascending:false}),[])
  const documentsWithLinks=await Promise.all(versions.map(async version=>({
    ...version,
    signed_url:await createSignedDocumentUrl(normalizeText(version.storage_bucket) || DOCUMENT_BUCKET,normalizeText(version.storage_path))
  })))
  return {
    success:true,
    portal_session:resolvedSession,
    booking:{
      id:bookingContext.booking.id,
      reference:bookingContext.booking.reference,
      brand_code:bookingContext.booking.brand_code,
      status:bookingContext.booking.status,
      payment_status:bookingContext.booking.payment_status,
      preferred_date:bookingContext.booking.preferred_date,
      total_amount:bookingContext.booking.total_amount,
      currency_code:bookingContext.booking.currency_code,
      customer_name:bookingContext.customer_name,
      customer_email:bookingContext.customer_email,
      service_name:bookingContext.service_name,
      quantity:bookingContext.booking.quantity
    },
    portal_requests:requests,
    booking_documents:documents,
    document_versions:documentsWithLinks
  }
}

const createPortalSelfServiceRequest=async(rawToken:string,payload:Json)=>{
  const portalContext=await resolvePortalSessionContext(rawToken)
  const bookingId=String((portalContext.portal_session as Json).booking_id || '')
  if(!bookingId)throw new Error('Portal session is invalid.')
  let attachmentUrl=null
  const fileName=normalizeText(payload.file_name)
  const fileBase64=normalizeText(payload.file_content_base64)
  if(fileName && fileBase64){
    const cleanBase64=fileBase64.includes(',') ? fileBase64.split(',').pop() || '' : fileBase64
    const fileBytes=Uint8Array.from(atob(cleanBase64),char=>char.charCodeAt(0))
    const uploadPath=`portal-uploads/${bookingId}/${Date.now()}-${fileName.replace(/[^a-zA-Z0-9._-]/g,'-')}`
    const upload=await adminClient.storage.from(DOCUMENT_BUCKET).upload(uploadPath,fileBytes,{
      contentType:normalizeText(payload.mime_type) || 'application/octet-stream',
      upsert:true
    })
    if(upload.error)throw new Error(String(upload.error.message || 'Upload failed.'))
    attachmentUrl=uploadPath
  }
  return createPortalRequest({
    booking_id:bookingId,
    request_type:normalizeText(payload.request_type) || 'request_change',
    message:normalizeText(payload.message) || 'Portal request submitted by guest.',
    attachment_url:attachmentUrl,
    metadata:{
      created_from:'customer-portal',
      guest_email:(portalContext.booking as Json).customer_email || '',
      requested_date:normalizeText(payload.requested_date) || null
    }
  },'')
}

const syncReconciliationRecordForBooking=async(bookingId:string,userId:string | null='')=>{
  const booking=await safeMaybeSingle<Json>(adminClient.from('bookings').select('*').eq('id',bookingId).maybeSingle())
  if(!booking)return null
  const invoice=await safeMaybeSingle<Json>(adminClient.from('invoices').select('*').eq('booking_id',bookingId).maybeSingle())
  const payment=await safeMaybeSingle<Json>(adminClient.from('payments').select('*').eq('booking_id',bookingId).maybeSingle())
  const officeInvoices=await safeTableSelect<Json>(adminClient.from('office_invoices').select('*').eq('booking_id',bookingId),[])
  const refunds=await safeTableSelect<Json>(adminClient.from('refunds').select('*').eq('booking_id',bookingId),[])
  const guestOutstanding=Math.max(0,Number(invoice?.balance_amount || 0))
  const guestPaid=Math.max(0,Number(payment?.amount_received || payment?.amount || 0))
  const refundAmount=refunds.reduce((sum,refund)=>sum+Number(refund.amount || 0),0)
  const officePayables=officeInvoices.filter(item=>!['cancelled','paid','settled'].includes(normalizeText(item.status))).reduce((sum,item)=>sum+Number(item.total_amount || 0),0)
  const mismatchAmount=Number(Math.max(0,guestOutstanding + officePayables + refundAmount).toFixed(2))
  const status=mismatchAmount===0
    ? 'matched'
    : guestOutstanding>0 || officePayables>0
      ? 'open'
      : 'needs_review'
  const summary=[
    guestOutstanding>0 ? `Guest balance ${guestOutstanding.toFixed(2)} outstanding` : 'Guest fully reconciled',
    officePayables>0 ? `Office payables ${officePayables.toFixed(2)} pending` : 'No pending operator payout',
    refundAmount>0 ? `Refunds ${refundAmount.toFixed(2)} logged` : 'No refunds logged'
  ].join(' · ')
  const existing=await safeMaybeSingle<Json>(adminClient.from('reconciliation_records').select('*').eq('booking_id',bookingId).eq('reconciliation_type','booking_finance').maybeSingle())
  const row={
    booking_id:bookingId,
    invoice_id:safeUuid(invoice?.id),
    office_invoice_id:safeUuid(officeInvoices[0]?.id),
    payment_id:safeUuid(payment?.id),
    refund_id:safeUuid(refunds[0]?.id),
    reconciliation_type:'booking_finance',
    assigned_team:'finance',
    status,
    mismatch_amount:mismatchAmount,
    summary,
    metadata:{
      booking_total:Number(booking.total_amount || 0),
      guest_paid:guestPaid,
      guest_outstanding:guestOutstanding,
      office_payables:officePayables,
      refund_amount:refundAmount
    },
    last_checked_at:nowIso(),
    last_checked_by:safeUuid(userId)
  }
  const result=existing?.id
    ? await safeMaybeSingle<Json>(adminClient.from('reconciliation_records').update(row).eq('id',existing.id).select().single())
    : await safeMaybeSingle<Json>(adminClient.from('reconciliation_records').insert(row).select().single())
  return result
}

const syncAllReconciliationRecords=async(userId:string | null='')=>{
  const bookings=await safeTableSelect<Json>(adminClient.from('bookings').select('id').order('created_at',{ascending:false}).limit(250),[])
  for(const booking of bookings){
    await syncReconciliationRecordForBooking(String(booking.id || ''),userId)
  }
}

const updateReconciliationRecord=async(recordId:string,payload:Json,userId:string)=>{
  const updatePayload:Json={
    last_checked_at:nowIso(),
    last_checked_by:safeUuid(userId)
  }
  if(Object.prototype.hasOwnProperty.call(payload,'status'))updatePayload.status=normalizeText(payload.status)
  if(Object.prototype.hasOwnProperty.call(payload,'notes'))updatePayload.notes=normalizeText(payload.notes)
  if(Object.prototype.hasOwnProperty.call(payload,'summary'))updatePayload.summary=normalizeText(payload.summary)
  const record=await safeMaybeSingle<Json>(adminClient.from('reconciliation_records').update(updatePayload).eq('id',recordId).select().single())
  if(!record)throw new Error('Reconciliation record not found.')
  return { success:true, reconciliation_record:record }
}

const searchAdminEntities=(payload:{
  query:string
  bookings:Json[]
  customers:Json[]
  invoices:Json[]
  officeInvoices:Json[]
  operators:Json[]
}):SearchResult[]=>{
  const query=normalizeText(payload.query).toLowerCase()
  if(!query)return []
  const take=<T>(rows:T[],mapper:(row:T)=>SearchResult)=>rows.slice(0,8).map(mapper)
  return [
    ...take(payload.bookings.filter(item=>[
      item.reference,item.customer_name,item.customer_email,item.service_name
    ].join(' ').toLowerCase().includes(query)),item=>({
      kind:'booking',
      id:String(item.id || ''),
      label:String(item.reference || ''),
      meta:`${String(item.customer_name || '')} · ${String(item.service_name || '')}`,
      action:'bookings',
      booking_id:String(item.id || '')
    })),
    ...take(payload.customers.filter(item=>[
      item.full_name,item.email,item.phone
    ].join(' ').toLowerCase().includes(query)),item=>({
      kind:'customer',
      id:String(item.id || ''),
      label:String(item.full_name || item.email || ''),
      meta:String(item.email || item.phone || ''),
      action:'customers'
    })),
    ...take(payload.invoices.filter(item=>[
      item.invoice_number,item.status
    ].join(' ').toLowerCase().includes(query)),item=>({
      kind:'guest_invoice',
      id:String(item.id || ''),
      label:String(item.invoice_number || ''),
      meta:`${String(item.status || '')} · ${Number(item.total_amount || 0).toFixed(2)}`,
      action:'reports',
      booking_id:String(item.booking_id || '')
    })),
    ...take(payload.officeInvoices.filter(item=>[
      item.invoice_number,item.invoice_type,item.status
    ].join(' ').toLowerCase().includes(query)),item=>({
      kind:'office_invoice',
      id:String(item.id || ''),
      label:String(item.invoice_number || ''),
      meta:`${String(item.invoice_type || '')} · ${Number(item.total_amount || 0).toFixed(2)}`,
      action:'reconciliation',
      booking_id:String(item.booking_id || '')
    })),
    ...take(payload.operators.filter(item=>[
      item.company_name,item.code,item.contact_name,item.email
    ].join(' ').toLowerCase().includes(query)),item=>({
      kind:'operator',
      id:String(item.id || ''),
      label:String(item.company_name || ''),
      meta:String(item.code || item.email || ''),
      action:'platform'
    })),
    ...[
      { label:'Open reconciliation center', meta:'Finance workflow', action:'reconciliation' },
      { label:'Open system health', meta:'Jobs, emails, webhooks, callbacks', action:'health' },
      { label:'Open command center', meta:'Daily operations dashboard', action:'dashboard' }
    ].filter(item=>item.label.toLowerCase().includes(query) || item.meta.toLowerCase().includes(query)).map(item=>({
      kind:'shortcut',
      id:item.action,
      label:item.label,
      meta:item.meta,
      action:item.action
    }))
  ].slice(0,20)
}

const listAllAuthUsers=async()=>{
  const users:any[]=[]
  let page=1
  while(true){
    const { data,error }=await adminClient.auth.admin.listUsers({ page, perPage:200 })
    if(error)throw new Error(String(error.message || 'Failed to list auth users.'))
    const batch=data?.users || []
    users.push(...batch)
    if(batch.length<200)break
    page+=1
  }
  return users
}

const listSkybookAdminUsers=async()=>{
  const [authUsers,appUsers]=await Promise.all([
    listAllAuthUsers(),
    safeTableSelect<Json>(adminClient.from('app_users').select('id,full_name,role,is_active,permissions').order('created_at',{ascending:true}),[])
  ])
  const appById=new Map(appUsers.map(user=>[String(user.id),user]))
  return authUsers.map(user=>{
    const appUser=appById.get(String(user.id)) || {}
    const role=normalizeText(appUser.role) || 'booking_agent'
    const username=resolveAuthUsername(user as unknown as Json)
    return {
      id:user.id,
      username,
      full_name:normalizeText(appUser.full_name) || normalizeText(user.user_metadata?.full_name) || normalizeText(user.email),
      role,
      is_active:appUser.is_active===undefined ? false : Boolean(appUser.is_active),
      permissions:sanitizePermissionMap(appUser.permissions),
      effective_permissions:{...resolveProfilePermissions({ role }),...sanitizePermissionMap(appUser.permissions)},
      last_sign_in_at:user.last_sign_in_at || null,
      created_at:user.created_at || null,
      has_access:appUser.is_active===true
    }
  }).sort((left,right)=>{
    if(left.has_access!==right.has_access)return left.has_access ? -1 : 1
    return String(left.username).localeCompare(String(right.username))
  })
}

const upsertSkybookAdminUser=async(payload:Json)=>{
  const requestedRole=normalizeText(payload.role).toLowerCase() || 'booking_agent'
  if(!(requestedRole in SKYBOOK_ROLE_DEFAULTS))throw new Error('Invalid admin role.')
  const requestedId=normalizeText(payload.id)
  const requestedUsername=normalizeUsername(payload.username)
  const requestedPassword=normalizeText(payload.password)
  if(!requestedUsername)throw new Error('Username is required.')
  const authUsers=await listAllAuthUsers()
  const existingByUsername=authUsers.find(user=>resolveAuthUsername(user as unknown as Json)===requestedUsername)
  if(existingByUsername && requestedId && existingByUsername.id!==requestedId){
    throw new Error('That username is already in use.')
  }
  let authUser=authUsers.find(user=>requestedId ? user.id===requestedId : resolveAuthUsername(user as unknown as Json)===requestedUsername)
  if(!authUser && !requestedPassword)throw new Error('Password is required when creating a new admin user.')
  if(!authUser){
    const syntheticEmail=createInternalAdminEmail(requestedUsername)
    const { data,error }=await adminClient.auth.admin.createUser({
      email:syntheticEmail,
      password:requestedPassword,
      email_confirm:true,
      user_metadata:{
        username:requestedUsername,
        full_name:normalizeText(payload.full_name) || requestedUsername
      }
    })
    if(error || !data?.user)throw new Error(String(error?.message || 'Unable to create admin credentials.'))
    authUser=data.user
  }else{
    const authUpdatePayload:Record<string,unknown>={
      user_metadata:{
        ...(authUser.user_metadata||{}),
        username:requestedUsername,
        full_name:normalizeText(payload.full_name) || normalizeText(authUser.user_metadata?.full_name) || normalizeText(authUser.email)
      }
    }
    if(requestedPassword)authUpdatePayload.password=requestedPassword
    const { error }=await adminClient.auth.admin.updateUserById(authUser.id,authUpdatePayload)
    if(error)throw new Error(String(error.message || 'Unable to update admin credentials.'))
  }
  const fullName=normalizeText(payload.full_name) || normalizeText(authUser.user_metadata?.full_name) || requestedUsername
  const isNewUser=!authUsers.find(user=>requestedId ? user.id===requestedId : resolveAuthUsername(user as unknown as Json)===requestedUsername) || !requestedId && !authUsers.find(user=>resolveAuthUsername(user as unknown as Json)===requestedUsername)
  const row={
    id:authUser.id,
    full_name:fullName,
    role:requestedRole,
    is_active:payload.is_active!==false,
    permissions:sanitizePermissionMap(payload.permissions),
    ...(isNewUser ? {must_change_password:true} : {})
  }
  const { error }=await adminClient.from('app_users').upsert(row,{onConflict:'id'})
  if(error)throw new Error(String(error.message || 'Unable to save admin user.'))
  return { success:true, admin_user:row }
}

const loginAdminWithUsername=async(payload:Json)=>{
  const username=normalizeUsername(payload.username)
  const password=normalizeText(payload.password)
  if(!username || !password)throw new Error('Username and password are required.')
  const authUsers=await listAllAuthUsers()
  const authUser=authUsers.find(user=>resolveAuthUsername(user as unknown as Json)===username)
  if(!authUser?.email)throw new Error('Invalid username or password.')
  const authBrowser=createClient(supabaseUrl,supabaseAnonKey,{auth:{persistSession:false}})
  const { data,error }=await authBrowser.auth.signInWithPassword({
    email:normalizeText(authUser.email),
    password
  })
  if(error || !data?.session)throw new Error('Invalid username or password.')
  const { data:appUser }=await adminClient.from('app_users').select('must_change_password').eq('id',authUser.id).maybeSingle()
  return { session:data.session, user:data.user, must_change_password:Boolean(appUser?.must_change_password) }
}

const normalizeDiscountAmount=(total:number,discountType:string,discountValue:number)=>{
  if(discountType==='fixed')return Number(Math.min(total,discountValue).toFixed(2))
  return Number(Math.min(total,total*(discountValue/100)).toFixed(2))
}

const normalizeInvoicePrefix=(value:unknown,fallback='SB')=>{
  const normalized=normalizeText(value).replace(/[^A-Z0-9]/gi,'').toUpperCase()
  return normalized || fallback
}

const reserveInvoiceNumber=async(scope:'guest_invoice' | 'office_invoice',brandCode:string,prefix:string,bookingId='')=>{
  const preferredPrefix=normalizeInvoicePrefix(prefix,scope==='office_invoice' ? 'OFF' : 'INV')
  const { data,error }=await adminClient.rpc('reserve_invoice_number',{
    p_invoice_scope:scope,
    p_brand_code:normalizeText(brandCode) || 'true-travel',
    p_preferred_prefix:preferredPrefix,
    p_booking_id:safeUuid(bookingId)
  })
  if(!error&&normalizeText(data))return normalizeText(data)
  if(error&&!['42883','PGRST202','PGRST205'].includes(String(error.code || '')))throw error
  return `${preferredPrefix}-${scope==='office_invoice' ? 'OFF' : 'INV'}-${new Date().toISOString().slice(0,10).replace(/-/g,'')}-${crypto.randomUUID().slice(0,8).toUpperCase()}`
}

const isSafeMediaUrl=(url:string)=>/^https?:\/\//i.test(url)
const normalizeServiceMedia=(value:unknown,serviceName='')=>{
  if(!Array.isArray(value))return []
  return value.map((item,index)=>{
    if(typeof item==='string'){
      const url=normalizeText(item)
      if(!url||!isSafeMediaUrl(url))return null
      return {
        url,
        alt:serviceName ? `${serviceName} image ${index+1}` : '',
        caption:''
      }
    }
    if(!item || typeof item!=='object' || Array.isArray(item))return null
    const media=normalizeJsonRecord(item)
    const url=normalizeText(media.url || media.src)
    if(!url||!isSafeMediaUrl(url))return null
    return {
      url,
      alt:normalizeText(media.alt || media.label || (serviceName ? `${serviceName} image ${index+1}` : '')),
      caption:normalizeText(media.caption)
    }
  }).filter(item=>Boolean(item?.url))
}

const fetchServices=async({slug='',includeInactive=false,brandCode=''}:{slug?:string,includeInactive?:boolean,brandCode?:string}={})=>{
  let query=adminClient
    .from('services')
    .select('id,slug,name,short_description,full_description,duration_label,unit_label,preferred_date_mode,base_price,adult_price,child_price,currency_code,is_active,requires_manual_confirmation,payment_mode,deposit_type,deposit_value,metadata,media')
    .order('name',{ascending:true})
  if(!includeInactive)query=query.eq('is_active',true)
  if(slug)query=query.eq('slug',slug)
  const { data,error }=await query
  if(error)throw error
  return (data||[])
    .filter(service=>{
      if(!brandCode)return true
      const configured=Array.isArray(service.metadata?.brand_codes) ? service.metadata.brand_codes : []
      return !configured.length || configured.includes(brandCode)
    })
    .map(service=>({
    id:service.id,
    slug:service.slug,
    category_slug:String(service.metadata?.category_slug||'coastal-tours'),
    name:service.name,
    short_description:service.short_description||'',
    full_description:service.full_description||service.short_description||'',
    duration_label:service.duration_label||'Flexible',
    unit_label:service.unit_label||'guest',
    preferred_date_mode:service.preferred_date_mode,
    base_price:Number(service.base_price||0),
    adult_price:service.adult_price!=null ? Number(service.adult_price) : null,
    child_price:service.child_price!=null ? Number(service.child_price) : null,
    currency:service.currency_code||'NAD',
    is_active:service.is_active,
    requires_manual_confirmation:service.requires_manual_confirmation,
    payment_mode:service.payment_mode,
    deposit_type:service.deposit_type,
    deposit_value:Number(service.deposit_value||0),
    media_url:Array.isArray(service.media)&&service.media.length ? String(service.media[0]?.url||'') : '',
    media_gallery:normalizeServiceMedia(service.media,service.name),
    is_quote_only:Boolean(service.metadata?.is_quote_only),
    highlight_points:Array.isArray(service.metadata?.highlight_points) ? service.metadata.highlight_points : [],
    brand_codes:Array.isArray(service.metadata?.brand_codes) ? service.metadata.brand_codes : [],
    minimum_pax:Math.max(1,Number(service.metadata?.minimum_pax||1)||1),
    departure_window:normalizeText(service.metadata?.departure_window),
    pickup_time:normalizeText(service.metadata?.pickup_time),
    // Carried as metadata so the console's shared service normaliser keeps it (Guides report trips).
    metadata:{ crew_slots:normalizeCrewSlots(service.metadata?.crew_slots) },
    departure_times:Array.isArray(service.metadata?.departure_times)
      ? (service.metadata.departure_times as Array<{label?:string,time?:string,pickup_time?:string}|string>).map(item=>
          typeof item==='object' && item!==null
            ? {label:normalizeText(item.label),time:normalizeText(item.time),pickup_time:normalizeText(item.pickup_time)}
            : {label:normalizeText(item as string),time:'',pickup_time:''}
        ).filter(item=>item.label||item.time)
      : [],
    addons:[]
  }))
}

const getServiceBySlug=async(slug:string,includeInactive=false,brandCode='')=>{
  const services=await fetchServices({slug,includeInactive,brandCode})
  if(!services.length)throw new Error('Service not found.')
  return services[0]
}

const calculatePricing=(service:Json,payload:Json,settings:Json,discountAmount=0)=>{
  const minimumPax=Math.max(1,Number(service.minimum_pax||1)||1)
  const adultQty=Math.max(0,Number(payload.adult_quantity||0)||0)
  const childQty=Math.max(0,Number(payload.child_quantity||0)||0)
  const splitQty=adultQty+childQty
  const quantity=splitQty>0 ? Math.max(minimumPax,splitQty) : Math.max(minimumPax,Number(payload.quantity||minimumPax)||minimumPax)
  const basePrice=Number(service.base_price||0)
  const adultPrice=service.adult_price!=null ? Number(service.adult_price) : null
  const childPrice=service.child_price!=null ? Number(service.child_price) : null
  // When the service carries adult/child pricing, total = adults×adult_price + children×child_price.
  // Otherwise fall back to the flat base_price × quantity. This mirrors booking-shared.js so the
  // saved total matches the admin price preview and the public booking page.
  const hasAdultChildPricing=adultPrice!=null && adultPrice>0
  const subtotal=hasAdultChildPricing && splitQty>0
    ? Number(((adultQty*(adultPrice||0))+(childQty*(childPrice||0))).toFixed(2))
    : Number((basePrice*quantity).toFixed(2))
  const taxRate=Number(payload.taxRate ?? settings.taxRate ?? 0)
  const serviceFee=Number(payload.serviceFee ?? settings.serviceFee ?? 0)
  const taxAmount=Number((subtotal*(taxRate/100)).toFixed(2))
  const totalBeforeDiscount=Number((subtotal+taxAmount+serviceFee).toFixed(2))
  const totalAmount=Number(Math.max(0,totalBeforeDiscount-discountAmount).toFixed(2))
  const paymentMode=String(payload.payment_mode||service.payment_mode||settings.paymentMode||'deposit')
  const depositType=String(service.deposit_type||settings.defaultDepositType||'percentage')
  const depositValue=Number(service.deposit_value ?? settings.defaultDepositValue ?? 30)
  const amountDueNow=paymentMode==='full'
    ? totalAmount
    : depositType==='fixed'
      ? Math.min(totalAmount,depositValue)
      : Number((totalAmount*(depositValue/100)).toFixed(2))
  return {
    quantity,
    adultQuantity:adultQty,
    childQuantity:childQty,
    adultPrice:hasAdultChildPricing ? adultPrice : null,
    childPrice:hasAdultChildPricing ? (childPrice||0) : null,
    subtotalAmount:subtotal,
    taxAmount,
    serviceFeeAmount:Number(serviceFee.toFixed(2)),
    discountAmount:Number(discountAmount.toFixed(2)),
    totalBeforeDiscount,
    totalAmount,
    amountDueNow:Number(amountDueNow.toFixed(2)),
    amountDueLater:Number(Math.max(0,totalAmount-amountDueNow).toFixed(2))
  }
}

const validatePublicBookingPayload=(service:Json,payload:Json)=>{
  const customer=(payload.customer||{}) as Json
  const isAdmin=payload.admin_created===true
  const errors:string[]=[]
  const minimumPax=Math.max(1,Number(service.minimum_pax||1)||1)
  if(!normalizeText(payload.service_slug))errors.push('Service is required.')
  if(!isAdmin&&!normalizeText(customer.full_name))errors.push('Customer full name is required.')
  if(!isAdmin){
    if(!normalizeText(customer.email)||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizeText(customer.email)))errors.push('Valid customer email is required.')
    if(!normalizeText(customer.phone))errors.push('Phone or WhatsApp is required.')
  }else{
    const email=normalizeText(customer.email)
    if(email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))errors.push('Enter a valid email address.')
  }
  if(!isAdmin && Number(payload.quantity||0)<minimumPax)errors.push(`Quantity must be at least ${minimumPax}.`)
  if(String(service.preferred_date_mode)==='required'&&!normalizeText(payload.preferred_date))errors.push('Preferred date is required for this service.')
  if(payload.accept_terms!==true && !isAdmin)errors.push('Terms acceptance is required.')
  if(errors.length)throw new Error(errors[0])
}

const normalizeJsonRecord=(value:unknown):Json=>{
  if(value && typeof value==='object' && !Array.isArray(value))return value as Json
  return {}
}

const mergeNormalizedTextSet=(...values:unknown[])=>Array.from(new Set(
  values.flatMap(value=>Array.isArray(value) ? value : [value]).map(item=>normalizeText(item)).filter(Boolean)
))

const buildCustomerMetadata=(existingMetadata:Json,context:{
  brandCode?:string
  bookingSource?:string
  sourcePage?:string
  createdVia?:string
  notes?:string
})=>{
  const brandCode=normalizeText(context.brandCode)
  const bookingSource=normalizeText(context.bookingSource)
  const sourcePage=normalizeText(context.sourcePage)
  const createdVia=normalizeText(context.createdVia)
  const notes=normalizeText(context.notes)
  return {
    ...existingMetadata,
    last_booking_at:nowIso(),
    first_brand_code:normalizeText(existingMetadata.first_brand_code) || brandCode,
    last_brand_code:brandCode || normalizeText(existingMetadata.last_brand_code),
    last_booking_source:bookingSource || normalizeText(existingMetadata.last_booking_source),
    latest_source_page:sourcePage || normalizeText(existingMetadata.latest_source_page),
    latest_created_via:createdVia || normalizeText(existingMetadata.latest_created_via),
    latest_customer_note:notes || normalizeText(existingMetadata.latest_customer_note),
    brand_codes:mergeNormalizedTextSet(existingMetadata.brand_codes,brandCode),
    booking_sources:mergeNormalizedTextSet(existingMetadata.booking_sources,bookingSource)
  }
}

const buildBookingCustomerSnapshot=(customer:Json={})=>({
  full_name:normalizeText(customer.full_name),
  email:normalizeText(customer.email),
  phone:normalizeText(customer.phone),
  whatsapp:normalizeText(customer.whatsapp)||normalizeText(customer.phone),
  snapshot_at:nowIso()
})

const upsertCustomer=async(customer:Json,context:{
  brandCode?:string
  bookingSource?:string
  sourcePage?:string
  createdVia?:string
  notes?:string
  preserveExistingIdentity?:boolean
}={})=>{
  const rawEmail=normalizeText(customer.email).toLowerCase()
  const email=rawEmail||`noemail-${crypto.randomUUID()}@skybook.placeholder`
  const { data:existing }=await adminClient.from('customers').select('*').ilike('email',rawEmail?email:'').maybeSingle()
  if(existing){
    const existingMetadata=normalizeJsonRecord(existing.metadata)
    const identityPayload=context.preserveExistingIdentity
      ? {}
      : {
        full_name:normalizeText(customer.full_name)||existing.full_name,
        phone:normalizeText(customer.phone)||existing.phone,
        whatsapp:normalizeText(customer.whatsapp)||normalizeText(customer.phone)||existing.whatsapp
      }
    const { data,error }=await adminClient.from('customers').update({
      ...identityPayload,
      metadata:buildCustomerMetadata(existingMetadata,context)
    }).eq('id',existing.id).select().single()
    if(error)throw error
    return data
  }
  const { data,error }=await adminClient.from('customers').insert({
    full_name:normalizeText(customer.full_name)||'Guest',
    email,
    phone:normalizeText(customer.phone),
    whatsapp:normalizeText(customer.whatsapp)||normalizeText(customer.phone),
    metadata:buildCustomerMetadata({},context)
  }).select().single()
  if(error)throw error
  return data
}

const queueEmailLog=async({bookingId,customerId,recipientEmail,templateKey,subject,body,status='queued',metadata={}}:{
  bookingId:string
  customerId:string
  recipientEmail:string
  templateKey:string
  subject:string
  body:string
  status?:string
  metadata?:Json
})=>{
  const { data,error }=await adminClient.from('email_logs').insert({
    booking_id:bookingId,
    customer_id:customerId,
    template_key:templateKey,
    recipient_email:recipientEmail,
    subject,
    rendered_body:body,
    status,
    metadata
  }).select().single()
  if(error)throw error
  return data
}

const readEmailIntegrationConfig=async(brandCode='true-travel')=>{
  const integrations=normalizeJsonRecord(await getSettingValue('integrations',{}))
  const emailConfig=normalizeJsonRecord(integrations.email)
  return {
    provider:normalizeText(Deno.env.get('EMAIL_PROVIDER') || emailConfig.provider || 'emailjs'),
    emailjsServiceId:normalizeText(Deno.env.get('EMAILJS_SERVICE_ID') || emailConfig.emailjs_service_id),
    emailjsPublicKey:normalizeText(Deno.env.get('EMAILJS_PUBLIC_KEY') || emailConfig.emailjs_public_key),
    emailjsPrivateKey:normalizeText(Deno.env.get('EMAILJS_PRIVATE_KEY') || emailConfig.emailjs_private_key),
    emailjsTemplateBookingReceived:normalizeText(Deno.env.get('EMAILJS_TEMPLATE_BOOKING_RECEIVED') || emailConfig.emailjs_template_booking_received || 'template_booking_received'),
    emailjsTemplateConsultantAlert:normalizeText(Deno.env.get('EMAILJS_TEMPLATE_CONSULTANT_ALERT') || emailConfig.emailjs_template_consultant_alert || 'template_consultant_alert'),
    // Resend. The API key is read from the function secret only — never from
    // the settings table, so it is not exposed through the admin settings API.
    resendApiKey:normalizeText(Deno.env.get('RESEND_API_KEY')),
    resendFrom:normalizeText(
      Deno.env.get('RESEND_FROM_' + brandCode.replace(/[^a-z0-9]+/gi,'_').toUpperCase())
      || Deno.env.get('RESEND_FROM')
      || emailConfig.resend_from
    ),
    resendReplyTo:normalizeText(Deno.env.get('RESEND_REPLY_TO') || emailConfig.resend_reply_to)
  }
}

// Default Resend sender per brand. Overridable with RESEND_FROM_TRUE_TRAVEL /
// RESEND_FROM_IVENTURE (or a single RESEND_FROM for both). The sending domain
// must be verified in Resend or the API rejects the message.
const BRAND_RESEND_FROM:Record<string,string>={
  'true-travel':'True Travel Bookings <bookings@truetravelnam.net>',
  iventure:'Iventure Bookings <bookings@iventuretours.net>'
}

const tryParseJson=async(response:Response)=>{
  try{
    return await response.json()
  }catch{
    return {}
  }
}

const getConfiguredBrandSupportEmail=async(brandCode:string)=>{
  const config=normalizeJsonRecord(await getSettingValue('config',{
    supportEmail:BRAND_SUPPORT_EMAILS['true-travel'],
    supportEmailsByBrand:BRAND_SUPPORT_EMAILS
  }))
  const supportEmailsByBrand=normalizeJsonRecord(config.supportEmailsByBrand)
  return normalizeText(
    supportEmailsByBrand[brandCode]
    || config.supportEmail
    || BRAND_SUPPORT_EMAILS[brandCode as keyof typeof BRAND_SUPPORT_EMAILS]
  )
}

const markEmailLogSent=async(emailLog:Json,provider:string,responseStatus:number,extraMetadata:Json={},providerMessageId='')=>{
  await adminClient.from('email_logs').update({
    status:'sent',
    sent_at:nowIso(),
    error_message:null,
    ...(providerMessageId ? {provider_message_id:providerMessageId} : {}),
    metadata:{
      ...normalizeJsonRecord(emailLog.metadata),
      dispatch_provider:provider,
      response_status:responseStatus,
      ...extraMetadata
    }
  }).eq('id',String(emailLog.id || ''))
}

const markEmailLogFailed=async(emailLog:Json,provider:string,responseStatus:number,errorMessage:string)=>{
  await adminClient.from('email_logs').update({
    status:'failed',
    error_message:errorMessage,
    metadata:{
      ...normalizeJsonRecord(emailLog.metadata),
      dispatch_provider:provider,
      response_status:responseStatus
    }
  }).eq('id',String(emailLog.id || ''))
}

const dispatchViaResend=async(emailLog:Json,brandCode:string,config:Json)=>{
  const apiKey=normalizeText(config.resendApiKey)
  const from=normalizeText(config.resendFrom)
    || BRAND_RESEND_FROM[brandCode as keyof typeof BRAND_RESEND_FROM]
    || BRAND_RESEND_FROM['true-travel']
  const to=normalizeText(emailLog.recipient_email)
  if(!to)throw new Error('Resend dispatch is missing a recipient address.')
  const html=normalizeText(emailLog.metadata?.rendered_html)
  const text=String(emailLog.rendered_body || '')
  const replyTo=normalizeText(config.resendReplyTo)
  const payload:Json={
    from,
    to:[to],
    subject:String(emailLog.subject || ''),
    text,
    ...(html ? {html} : {}),
    ...(replyTo ? {reply_to:replyTo} : {})
  }
  const response=await fetch('https://api.resend.com/emails',{
    method:'POST',
    headers:{
      'Content-Type':'application/json',
      Authorization:'Bearer ' + apiKey
    },
    body:JSON.stringify(payload)
  })
  if(!response.ok){
    const errorText=await response.text().catch(()=>'')
    const errorMessage=normalizeText(errorText) || ('Resend dispatch failed with status ' + response.status + '.')
    await markEmailLogFailed(emailLog,'resend',response.status,errorMessage)
    throw new Error(errorMessage)
  }
  const result=normalizeJsonRecord(await tryParseJson(response))
  await markEmailLogSent(emailLog,'resend',response.status,{
    resend_id:normalizeText(result.id),
    resend_from:from
  },normalizeText(result.id))
  return { status:'sent', provider:'resend', id:normalizeText(result.id) }
}

const dispatchEmailLog=async(emailLog:Json)=>{
  const brandCode=normalizeText(emailLog.metadata?.brand_code) || 'true-travel'
  const config=await readEmailIntegrationConfig(brandCode)
  const provider=normalizeText(config.provider)
  if(provider==='resend'){
    if(!normalizeText(config.resendApiKey)){
      await adminClient.from('email_logs').update({
        status:'queued',
        metadata:{
          ...normalizeJsonRecord(emailLog.metadata),
          dispatch_provider:'resend',
          dispatch_mode:'queue_only',
          dispatch_note:'RESEND_API_KEY is not set on the booking-api function.'
        }
      }).eq('id',String(emailLog.id || ''))
      return { status:'queued', provider:'resend' }
    }
    return await dispatchViaResend(emailLog,brandCode,config as unknown as Json)
  }
  if(provider!=='emailjs' || !config.emailjsServiceId || !config.emailjsPublicKey || !config.emailjsPrivateKey){
    await adminClient.from('email_logs').update({
      status:'queued',
      metadata:{
        ...normalizeJsonRecord(emailLog.metadata),
        dispatch_provider:provider || 'log_only',
        dispatch_mode:'queue_only'
      }
    }).eq('id',String(emailLog.id || ''))
    return { status:'queued', provider:provider || 'log_only' }
  }

  const templateKey=normalizeText(emailLog.metadata?.template_key) || normalizeText(emailLog.template_key) || 'booking_received'
  const templateId=templateKey==='consultant_alert'
    ? config.emailjsTemplateConsultantAlert
    : config.emailjsTemplateBookingReceived

  const response=await fetch('https://api.emailjs.com/api/v1.0/email/send',{
    method:'POST',
    headers:{ 'Content-Type':'application/json' },
    body:JSON.stringify({
      service_id:config.emailjsServiceId,
      template_id:templateId,
      user_id:config.emailjsPublicKey,
      accessToken:config.emailjsPrivateKey,
      template_params:{
        to_email:String(emailLog.recipient_email || ''),
        subject:String(emailLog.subject || ''),
        message:String(emailLog.rendered_body || ''),
        html_content:normalizeText(emailLog.metadata?.rendered_html) || '',
        brand_code:brandCode
      }
    })
  })

  if(!response.ok){
    const errorText=await response.text().catch(()=>'')
    const errorMessage=normalizeText(errorText) || ('EmailJS dispatch failed with status ' + response.status + '.')
    await adminClient.from('email_logs').update({
      status:'failed',
      error_message:errorMessage,
      metadata:{
        ...normalizeJsonRecord(emailLog.metadata),
        dispatch_provider:'emailjs',
        response_status:response.status
      }
    }).eq('id',String(emailLog.id || ''))
    throw new Error(errorMessage)
  }

  await adminClient.from('email_logs').update({
    status:'sent',
    sent_at:nowIso(),
    error_message:null,
    metadata:{
      ...normalizeJsonRecord(emailLog.metadata),
      dispatch_provider:'emailjs',
      response_status:response.status
    }
  }).eq('id',String(emailLog.id || ''))
  return { status:'sent', provider:'emailjs' }
}

const readWhatsAppConfig=()=>({
  provider:normalizeText(Deno.env.get('WHATSAPP_PROVIDER')) || 'log_only',
  twilioAccountSid:normalizeText(Deno.env.get('TWILIO_ACCOUNT_SID')),
  twilioAuthToken:normalizeText(Deno.env.get('TWILIO_AUTH_TOKEN')),
  twilioFrom:normalizeText(Deno.env.get('TWILIO_WHATSAPP_FROM')),
  ultraMsgInstanceId:normalizeText(Deno.env.get('ULTRAMSG_INSTANCE_ID')),
  ultraMsgToken:normalizeText(Deno.env.get('ULTRAMSG_TOKEN')),
  greenApiInstanceId:normalizeText(Deno.env.get('GREENAPI_INSTANCE_ID')),
  greenApiToken:normalizeText(Deno.env.get('GREENAPI_TOKEN'))
})

const sendWhatsAppMessage=async(to:string,body:string)=>{
  const cfg=readWhatsAppConfig()
  const normalizedTo=normalizeText(to).replace(/\s/g,'').replace(/^\+/,'')
  if(!normalizedTo||!body)return
  if(cfg.provider==='greenapi'&&cfg.greenApiInstanceId&&cfg.greenApiToken){
    const chatId=`${normalizedTo}@c.us`
    await fetch(`https://api.green-api.com/waInstance${cfg.greenApiInstanceId}/sendMessage/${cfg.greenApiToken}`,{
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({chatId,message:body})
    })
    return
  }
  if(cfg.provider==='twilio'&&cfg.twilioAccountSid&&cfg.twilioAuthToken&&cfg.twilioFrom){
    const fromNumber=cfg.twilioFrom.startsWith('whatsapp:') ? cfg.twilioFrom : `whatsapp:${cfg.twilioFrom}`
    const toNumber=`whatsapp:+${normalizedTo}`
    const credentials=btoa(`${cfg.twilioAccountSid}:${cfg.twilioAuthToken}`)
    await fetch(`https://api.twilio.com/2010-04-01/Accounts/${cfg.twilioAccountSid}/Messages.json`,{
      method:'POST',
      headers:{'Content-Type':'application/x-www-form-urlencoded',Authorization:`Basic ${credentials}`},
      body:new URLSearchParams({From:fromNumber,To:toNumber,Body:body}).toString()
    })
    return
  }
  if(cfg.provider==='ultramsg'&&cfg.ultraMsgInstanceId&&cfg.ultraMsgToken){
    await fetch(`https://api.ultramsg.com/${cfg.ultraMsgInstanceId}/messages/chat`,{
      method:'POST',
      headers:{'Content-Type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams({token:cfg.ultraMsgToken,to:`+${normalizedTo}`,body}).toString()
    })
    return
  }
  console.info(`[WhatsApp log_only] to=${normalizedTo} body=${body}`)
}

const loadBookingEmailContext=async(bookingId:string)=>{
  const booking=await safeMaybeSingle<Json>(adminClient.from('bookings').select('*').eq('id',bookingId).maybeSingle())
  if(!booking)throw new Error('Booking not found for queued email.')
  const [customer,service,brand]=await Promise.all([
    safeMaybeSingle<Json>(adminClient.from('customers').select('*').eq('id',String(booking.customer_id || '')).maybeSingle()),
    safeMaybeSingle<Json>(adminClient.from('services').select('*').eq('id',String(booking.service_id || '')).maybeSingle()),
    getBrandByCode(normalizeText(booking.brand_code) || 'true-travel')
  ])
  return { booking, customer, service, brand }
}

const normalizeAbsoluteUrl=(value:unknown)=>{
  const raw=normalizeText(value)
  if(!raw)return ''
  const withProtocol=/^https?:\/\//i.test(raw) ? raw : `https://${raw}`
  try{return new URL(withProtocol).toString().replace(/\/+$/,'')}catch{return ''}
}

const buildBookingPaymentPageUrl=(booking:Json,brand:Json | null=null,token='')=>{
  const brandProfile=mergeBrandProfile(brand || getDefaultBrandProfile(booking.brand_code))
  const baseUrl=normalizeAbsoluteUrl(brandProfile.website_url) || 'https://truetravelnam.net'
  const paymentUrl=new URL('payment.html',`${baseUrl}/`)
  const reference=normalizeText(booking.reference)
  const paymentToken=normalizeText(token || normalizeJsonRecord(normalizeJsonRecord(booking.metadata).payment_link).token)
  if(reference)paymentUrl.searchParams.set('reference',reference)
  if(paymentToken)paymentUrl.searchParams.set('token',paymentToken)
  paymentUrl.searchParams.set('source','skybook')
  paymentUrl.searchParams.set('pay','1')
  return paymentUrl.toString()
}

const enqueueBookingEmailJob=async({
  bookingId,
  customerId,
  templateKey,
  priority='normal',
  runAt=nowIso(),
  createdBy=null,
  payload={}
}:{
  bookingId:string
  customerId:string
  templateKey:string
  priority?:string
  runAt?:string
  createdBy?:string | null
  payload?:Json
})=>{
  await enqueueSystemJob({
    job_type:'email_notification',
    job_group:'communications',
    priority,
    run_at:runAt,
    booking_id:bookingId,
    customer_id:customerId,
    related_table:'email_logs',
    payload:{ template_key:templateKey, ...(payload||{}) },
    created_by:createdBy
  })
}

const renderBookingReceivedHtml=(vars:Record<string,string>,brandCode:string):string=>{
  const isTT=brandCode==='true-travel'
  const primary=isTT?'#0E3A52':'#17110d'
  const accent=isTT?'#2B8BAD':'#f5a400'
  const bg=isTT?'#F7F0E3':'#faf7f0'
  // Prefer the brand's configured logo so the admin controls it; fall back to
  // the built-in brand artwork only when a brand has none.
  const logo=normalizeText(vars.brand_logo) || (isTT
    ?'https://asagrwkixsaltkkrqdsz.supabase.co/storage/v1/object/public/True%20Travel/TT_Logo-removebg-preview.png'
    :'https://www.iventuretours.net/assets/media/brand/iv-logo-long-white.png')
  // Everything below is interpolated into markup, so escape at the source.
  const brand=escapeHtml(vars.brand_name||'True Travel')
  const em=escapeHtml(vars.brand_support_email||'')
  const ph=escapeHtml(vars.brand_support_phone||'')
  const emailRow=em?`<p style="margin:4px 0;font-size:14px"><a href="mailto:${em}" style="color:${accent};text-decoration:none">${em}</a></p>`:''
  const phoneRow=ph?`<p style="margin:4px 0;font-size:14px;color:#555">${ph}</p>`:''
  const article=/^[aeiou]/i.test(normalizeText(vars.brand_name)) ? 'An' : 'A'
  // Set when the guest booked on a retired brand's website (True Travel): the
  // booking is now handled by this brand, so the email opens by saying so.
  const previous=escapeHtml(vars.previous_brand_name||'')
  const intro=previous
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 28px;background:${bg};border-radius:10px;border:1px solid ${accent}"><tr><td style="padding:24px 26px">
<p style="margin:0 0 10px;font-size:12px;font-weight:700;color:${primary};letter-spacing:2px;text-transform:uppercase">A warm welcome to ${brand}</p>
<p style="margin:0 0 12px;color:#444;font-size:15px;line-height:1.7">Thank you for booking with ${previous}. We are delighted to share that ${previous} is joining our main company, <strong>${brand}</strong>, so your booking will be confirmed and looked after by the ${brand} team.</p>
<p style="margin:0 0 12px;color:#444;font-size:15px;line-height:1.7">Nothing changes for your trip: the same tours, the same experienced local guides and the same care in every detail. We have brought our teams together for one reason, to make your experience with us even smoother.</p>
<p style="margin:0;color:#444;font-size:15px;line-height:1.7">From here on you will hear from us as ${brand}. Your booking reference below is all you need.</p>
</td></tr></table>
<p style="margin:0 0 28px;color:#555;font-size:15px;line-height:1.65">We have received your booking request and a consultant will be in touch shortly to confirm timing, pickup details, and payment.</p>`
    : `<p style="margin:0 0 28px;color:#555;font-size:15px;line-height:1.65">Thank you for choosing <strong>${brand}</strong>! We have received your booking request and a consultant will be in touch shortly to confirm timing, pickup details, and payment.</p>`
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Booking Received – ${brand}</title></head>
<body style="margin:0;padding:0;background:${bg};font-family:Arial,Helvetica,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${bg}"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 2px 12px rgba(0,0,0,.08)">
<tr><td style="background:${primary};padding:36px;text-align:center">
<img src="${escapeHtml(logo)}" alt="${brand}" height="64" border="0" style="height:64px;width:auto;max-width:200px;display:block;margin:0 auto;border:0;outline:none;text-decoration:none;-ms-interpolation-mode:bicubic;color:#ffffff;font-family:Arial,Helvetica,sans-serif;font-size:18px;font-weight:700">
<p style="margin:16px 0 0;color:rgba(255,255,255,.75);font-size:12px;letter-spacing:3px;text-transform:uppercase">Booking Request Received</p>
</td></tr>
<tr><td style="padding:40px 40px 28px">
<p style="margin:0 0 8px;color:#333;font-size:16px">Hi <strong>${escapeHtml(vars.customer_name)}</strong>,</p>
${intro}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:28px"><tr>
<td style="background:${bg};border-radius:8px;padding:22px;text-align:center;border:2px solid ${accent}">
<p style="margin:0 0 6px;font-size:11px;letter-spacing:2px;text-transform:uppercase;color:#888">Booking Reference</p>
<p style="margin:0;font-size:30px;font-weight:700;color:${primary};letter-spacing:3px">${escapeHtml(vars.booking_reference)}</p>
</td></tr></table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:28px;border-radius:8px;overflow:hidden;border:1px solid #e8e8e8">
<tr style="background:${primary}"><td colspan="2" style="padding:12px 18px;font-size:11px;letter-spacing:2px;text-transform:uppercase;color:rgba(255,255,255,.85);font-weight:600">Your Booking Details</td></tr>
<tr><td style="padding:14px 18px;font-size:13px;color:#888;width:42%;border-bottom:1px solid #f0f0f0">Activity / Tour</td><td style="padding:14px 18px;font-size:14px;color:#222;font-weight:600;border-bottom:1px solid #f0f0f0">${escapeHtml(vars.service_name)}</td></tr>
<tr style="background:#fafafa"><td style="padding:14px 18px;font-size:13px;color:#888;border-bottom:1px solid #f0f0f0">Preferred Date</td><td style="padding:14px 18px;font-size:14px;color:#222;font-weight:600;border-bottom:1px solid #f0f0f0">${escapeHtml(vars.booking_date)}</td></tr>
<tr><td style="padding:14px 18px;font-size:13px;color:#888;border-bottom:1px solid #f0f0f0">Guests</td><td style="padding:14px 18px;font-size:14px;color:#222;font-weight:600;border-bottom:1px solid #f0f0f0">${escapeHtml(vars.guest_count)}</td></tr>
<tr style="background:#fafafa"><td style="padding:14px 18px;font-size:13px;color:#888">Total Amount</td><td style="padding:14px 18px;font-size:15px;color:${primary};font-weight:700">${escapeHtml(vars.total_amount)}</td></tr>
</table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:28px;background:${bg};border-radius:8px;border-left:4px solid ${accent}">
<tr><td style="padding:20px">
<p style="margin:0 0 8px;font-size:12px;font-weight:700;color:${primary};letter-spacing:1px;text-transform:uppercase">What happens next</p>
<p style="margin:0;font-size:14px;color:#555;line-height:1.7">${article} ${brand} consultant will contact you within a few hours to confirm your booking, arrange pickup, and share payment instructions. Please keep your reference number handy.</p>
</td></tr></table>
<p style="margin:0 0 6px;font-size:14px;color:#555">Questions? We are always here:</p>
${emailRow}${phoneRow}
</td></tr>
<tr><td style="background:${primary};padding:24px 40px;text-align:center">
<p style="margin:0 0 4px;font-size:13px;color:rgba(255,255,255,.6)">${brand} · Walvis Bay, Namibia</p>
${previous?`<p style="margin:0 0 4px;font-size:12px;color:rgba(255,255,255,.5)">${previous} is joining ${brand}.</p>`:''}
<p style="margin:0;font-size:12px;color:rgba(255,255,255,.35)">This is an automated booking confirmation. Please do not reply to this email.</p>
</td></tr>
</table>
</td></tr></table>
</body></html>`
}

// ── Consultant alert: the complete booking record ───────────────────────────
// The ops inbox must be able to action a booking without opening SkyBook, so
// every captured value is rendered — booking columns, the brand's booking-form
// answers by their configured labels, money, notes, and finally any metadata
// key not already shown, so a field the site starts sending tomorrow still
// appears without a code change.

const formatDetailValue=(value:unknown):string=>{
  if(value===null||value===undefined)return ''
  if(typeof value==='boolean')return value ? 'Yes' : 'No'
  if(Array.isArray(value))return value.map(item=>formatDetailValue(item)).filter(Boolean).join(', ')
  if(typeof value==='object'){
    const entries=Object.entries(value as Record<string,unknown>)
      .map(([k,v])=>{
        const rendered=formatDetailValue(v)
        return rendered ? `${humanizeFieldKey(k)}: ${rendered}` : ''
      })
      .filter(Boolean)
    return entries.join(' · ')
  }
  return normalizeText(value)
}

const humanizeFieldKey=(key:string)=>normalizeText(key)
  .replace(/[_-]+/g,' ')
  .replace(/([a-z0-9])([A-Z])/g,'$1 $2')
  .replace(/\s+/g,' ')
  .trim()
  .replace(/^./,c=>c.toUpperCase())

// Metadata keys rendered in their own sections, or internal bookkeeping that
// would only add noise to an ops email.
const CONSULTANT_METADATA_SKIP=new Set([
  'custom_fields','customer_snapshot','source','brand_code','source_page',
  'created_via','guide_name','payment_link','operational_details','site_brand'
])

type DetailRow=[string,string]
type DetailSection={ title:string, rows:DetailRow[] }

const buildConsultantSections=(
  booking:Json,
  customer:Json | null,
  service:Json | null,
  brand:Json | null,
  formFields:Json[]
):DetailSection[]=>{
  const metadata=normalizeJsonRecord(booking.metadata)
  const customFields=normalizeJsonRecord(metadata.custom_fields)
  const currency=normalizeText(booking.currency_code) || 'NAD'
  const money=(value:unknown)=>`${currency} ${Number(value || 0).toFixed(2)}`

  const adults=Number(booking.adult_quantity || 0)
  const children=Number(booking.child_quantity || 0)
  const infants=Number(booking.infant_quantity || 0)

  const sections:DetailSection[]=[]

  sections.push({ title:'Booking', rows:[
    ['Reference',normalizeText(booking.reference)],
    ['Brand',normalizeText(brand?.name) || normalizeText(booking.brand_code)],
    ['Booked on',normalizeText(metadata.site_brand) ? `${BRAND_EMAIL_NAMES[normalizeText(metadata.site_brand) as keyof typeof BRAND_EMAIL_NAMES] || normalizeText(metadata.site_brand)} website${isRetiredBrand(metadata.site_brand) ? ` (now handled by ${normalizeText(brand?.name) || successorBrand(metadata.site_brand)})` : ''}` : ''],
    ['Status',normalizeText(booking.status)],
    ['Payment status',normalizeText(booking.payment_status) || 'Not recorded'],
    ['Service / tour',normalizeText(service?.name)],
    ['Preferred date',normalizeText(booking.preferred_date)],
    ['Confirmed date',normalizeText(booking.confirmed_date)],
    ['Booked at',normalizeText(booking.created_at)],
    ['Guide',normalizeText(metadata.guide_name)]
  ]})

  // Guest counts always print the number: a zero is a captured fact, not a gap.
  sections.push({ title:'Guests', rows:[
    ['Total guests',normalizeText(booking.quantity)],
    ['Adults',String(adults)],
    ['Children',String(children)],
    ['Infants',String(infants)]
  ]})

  sections.push({ title:'Client', rows:[
    ['Name',normalizeText(customer?.full_name)],
    ['Email',realEmail(customer?.email) || realEmail(booking.lookup_email) || 'NA'],
    ['Phone',normalizeText(customer?.phone)],
    ['WhatsApp',normalizeText(customer?.whatsapp)]
  ]})

  // Every field defined on the brand's booking form, in form order, by label —
  // including ones the guest left blank, so a consultant can see what was asked.
  const seenCustomKeys=new Set<string>()
  const formRows:DetailRow[]=[]
  for(const field of formFields){
    const id=normalizeText(field.id)
    if(!id)continue
    seenCustomKeys.add(id)
    formRows.push([normalizeText(field.label) || humanizeFieldKey(id),formatDetailValue(customFields[id])])
  }
  // Anything the site submitted that the form definition does not describe.
  for(const [key,value] of Object.entries(customFields)){
    if(seenCustomKeys.has(key))continue
    formRows.push([humanizeFieldKey(key),formatDetailValue(value)])
  }
  if(formRows.length)sections.push({ title:'Booking form answers', rows:formRows })

  const opDetails=normalizeJsonRecord(metadata.operational_details)
  const opRows=Object.entries(opDetails).map(([k,v])=>[humanizeFieldKey(k),formatDetailValue(v)] as DetailRow)
  if(opRows.length)sections.push({ title:'Operational details', rows:opRows })

  sections.push({ title:'Money', rows:[
    ['Currency',currency],
    ['Subtotal',money(booking.subtotal_amount)],
    ['Discounts / add-ons',money(booking.addons_amount)],
    ['Tax',money(booking.tax_amount)],
    ['Service fee',money(booking.service_fee_amount)],
    ['Total',money(booking.total_amount)],
    ['Due now',money(booking.amount_due_now)],
    ['Due later',money(booking.amount_due_later)]
  ]})

  sections.push({ title:'Notes', rows:[
    ['Guest notes',normalizeText(booking.customer_notes)],
    ['Internal notes',normalizeText(booking.internal_notes)],
    ['Cancellation reason',normalizeText(booking.cancellation_reason)]
  ]})

  sections.push({ title:'Origin', rows:[
    ['Source',normalizeText(booking.source) || normalizeText(metadata.source)],
    ['Capture page',normalizeText(metadata.source_page)],
    ['Created via',normalizeText(metadata.created_via)]
  ]})

  // Catch-all: any metadata the site sent that no section above covers.
  const extraRows:DetailRow[]=[]
  for(const [key,value] of Object.entries(metadata)){
    if(CONSULTANT_METADATA_SKIP.has(key))continue
    const rendered=formatDetailValue(value)
    if(rendered)extraRows.push([humanizeFieldKey(key),rendered])
  }
  if(extraRows.length)sections.push({ title:'Additional captured data', rows:extraRows })

  return sections
}

const renderConsultantAlertText=(sections:DetailSection[],heading:string)=>{
  const blocks=sections.map(section=>{
    const rows=section.rows.map(([label,value])=>`${label}: ${value || 'Not captured'}`)
    return `${section.title.toUpperCase()}\n${rows.join('\n')}`
  })
  return `${heading}\n\n${blocks.join('\n\n')}\n\nOpen SkyBook to action this booking.`
}

const escapeHtml=(value:unknown)=>String(value ?? '')
  .replace(/&/g,'&amp;')
  .replace(/</g,'&lt;')
  .replace(/>/g,'&gt;')
  .replace(/"/g,'&quot;')
  .replace(/'/g,'&#39;')

// Operations alert for the brand's bookings@ inbox. Unlike the guest email this
// one carries every captured field, so a consultant can action the booking
// without opening SkyBook first.
const renderConsultantAlertHtml=(sections:DetailSection[],vars:Record<string,string>,brandCode:string):string=>{
  const isTT=brandCode==='true-travel'
  const primary=isTT?'#0E3A52':'#17110d'
  const accent=isTT?'#2B8BAD':'#f5a400'
  const bg=isTT?'#F7F0E3':'#faf7f0'
  const brand=escapeHtml(vars.brand_name||'SkyBook')
  const row=([label,value]:DetailRow,shaded:boolean)=>{
    const text=normalizeText(value)
    return `<tr${shaded?' style="background:#fafafa"':''}><td style="padding:11px 18px;font-size:13px;color:#888;width:38%;border-bottom:1px solid #f0f0f0;vertical-align:top">${escapeHtml(label)}</td><td style="padding:11px 18px;font-size:14px;color:#222;font-weight:600;border-bottom:1px solid #f0f0f0;vertical-align:top;word-break:break-word">${text?escapeHtml(text):'<span style="color:#bbb;font-weight:400">Not captured</span>'}</td></tr>`
  }
  const section=(item:DetailSection)=>`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:20px;border-radius:8px;overflow:hidden;border:1px solid #e8e8e8">
<tr style="background:${primary}"><td colspan="2" style="padding:11px 18px;font-size:11px;letter-spacing:2px;text-transform:uppercase;color:rgba(255,255,255,.85);font-weight:600">${escapeHtml(item.title)}</td></tr>
${item.rows.map((r,i)=>row(r,i%2===1)).join('')}</table>`
  const mailto=realEmail(vars.customer_email).includes('@') ? realEmail(vars.customer_email) : ''
  const tel=normalizeText(vars.customer_phone)
  const contactLinks=[
    mailto?`<a href="mailto:${escapeHtml(mailto)}" style="display:inline-block;margin:0 8px 8px 0;padding:10px 18px;background:${accent};color:#fff;text-decoration:none;border-radius:6px;font-size:13px;font-weight:600">Email guest</a>`:'',
    tel?`<a href="tel:${escapeHtml(tel.replace(/[^+0-9]/g,''))}" style="display:inline-block;margin:0 8px 8px 0;padding:10px 18px;background:${primary};color:#fff;text-decoration:none;border-radius:6px;font-size:13px;font-weight:600">Call guest</a>`:''
  ].join('')
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>New booking ${escapeHtml(vars.booking_reference)}</title></head>
<body style="margin:0;padding:0;background:${bg};font-family:Arial,Helvetica,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${bg}"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="640" cellpadding="0" cellspacing="0" style="max-width:640px;width:100%;background:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 2px 12px rgba(0,0,0,.08)">
<tr><td style="background:${primary};padding:28px 36px">
<p style="margin:0;color:rgba(255,255,255,.7);font-size:11px;letter-spacing:3px;text-transform:uppercase">${brand} · New booking</p>
<p style="margin:8px 0 0;color:#ffffff;font-size:26px;font-weight:700;letter-spacing:2px">${escapeHtml(vars.booking_reference)}</p>
<p style="margin:6px 0 0;color:rgba(255,255,255,.75);font-size:14px">${escapeHtml(vars.customer_name)} · ${escapeHtml(vars.service_name)}</p>
</td></tr>
<tr><td style="padding:28px 36px 8px">
${sections.map(section).join('\n')}
${contactLinks?`<div style="margin:4px 0 24px">${contactLinks}</div>`:''}
</td></tr>
<tr><td style="background:${primary};padding:20px 36px;text-align:center">
<p style="margin:0;font-size:12px;color:rgba(255,255,255,.5)">Automated ${brand} operations alert from SkyBook.</p>
</td></tr>
</table>
</td></tr></table>
</body></html>`
}

const performQueuedEmailJob=async(job:Json)=>{
  const bookingId=normalizeText(job.booking_id)
  const templateKey=normalizeText(job.payload?.template_key) || 'status_changed'
  if(!bookingId)throw new Error('Queued email job is missing booking_id.')
  if(!['booking_received','consultant_alert'].includes(templateKey))return
  const { booking, customer, service, brand }=await loadBookingEmailContext(bookingId)
  const isConsultantAlert=templateKey==='consultant_alert'
  const recipientEmail=isConsultantAlert ? (BRAND_CONSULTANT_EMAILS[normalizeText(booking.brand_code) as keyof typeof BRAND_CONSULTANT_EMAILS] || BRAND_CONSULTANT_EMAILS['true-travel']) : realEmail(customer?.email)
  if(!recipientEmail)throw new Error(isConsultantAlert ? 'Email recipient is missing for queued email delivery.' : 'This guest has no email address, so no guest email was sent.')
  let subject=normalizeText(job.payload?.subject)
  let body=normalizeText(job.payload?.body)
  let templateVariables:Record<string,unknown>={}
  {
    const emailTemplates=await getSettingValue('email_templates',defaultEmailTemplates)
    const fallbackTemplate=(defaultEmailTemplates as unknown as Record<string,Json>)[templateKey] || defaultEmailTemplates.status_changed
    const configuredTemplate=(((emailTemplates||{}) as Json)[templateKey] || fallbackTemplate) as Json
    const bookingMetadata=normalizeJsonRecord(booking.metadata)
    // Booked on a retired brand's website and now handled by the brand that replaced it.
    const siteBrand=normalizeText(bookingMetadata.site_brand)
    const previousBrandName=isRetiredBrand(siteBrand) && successorBrand(siteBrand)===normalizeText(booking.brand_code)
      ? (BRAND_EMAIL_NAMES[siteBrand as keyof typeof BRAND_EMAIL_NAMES] || siteBrand)
      : ''
    const template=templateKey==='booking_received' && previousBrandName
      ? defaultEmailTemplates.booking_received_merged as unknown as Json
      : templateKey==='booking_received' && normalizeText(booking.brand_code)==='true-travel'
        ? defaultEmailTemplates.booking_received as unknown as Json
        : configuredTemplate
    const configuredSupportEmail=await getConfiguredBrandSupportEmail(normalizeText(booking.brand_code) || DEFAULT_BOOKING_BRAND)
    const customFields=normalizeJsonRecord(bookingMetadata.custom_fields)
    const customDetails=Object.keys(customFields).length ? JSON.stringify(customFields) : 'None captured'
    const totalAmount=`${normalizeText(booking.currency_code) || 'NAD'} ${Number(booking.total_amount || 0).toFixed(2)}`
    templateVariables={
      customer_name:customer?.full_name || 'Guest',
      customer_email:realEmail(customer?.email) || 'NA',
      customer_phone:customer?.phone || '',
      booking_reference:booking.reference,
      service_name:service?.name || 'Service',
      booking_date:booking.preferred_date || 'To be confirmed',
      total_amount:totalAmount,
      guest_count:String(booking.quantity || 1),
      booking_source:normalizeText(booking.source) || normalizeText(bookingMetadata.source) || 'website',
      capture_page:normalizeText(bookingMetadata.source_page) || 'Not captured',
      created_via:normalizeText(bookingMetadata.created_via) || 'website',
      customer_notes:normalizeText(booking.customer_notes) || 'No notes captured',
      custom_details:customDetails,
      booking_status:booking.status,
      payment_status:booking.payment_status,
      refund_amount:normalizeText(job.payload?.refund_amount),
      brand_name:normalizeText(brand?.name) || BRAND_EMAIL_NAMES[normalizeText(booking.brand_code) as keyof typeof BRAND_EMAIL_NAMES] || 'SkyBook',
      // The brand record wins (brands table, kept right by migrations). The saved
      // settings blob is only a fallback: an old console default once stored the
      // wrong Iventure address there, which put it in every guest email.
      brand_support_email:normalizeText(brand?.support_email) || configuredSupportEmail || BRAND_SUPPORT_EMAILS[normalizeText(booking.brand_code) as keyof typeof BRAND_SUPPORT_EMAILS] || '',
      brand_support_phone:normalizeText(brand?.support_phone),
      brand_website:normalizeText(brand?.website_url),
      // Resolved brand logo (admin setting → brand metadata → built-in default),
      // the same source the invoice PDF uses, so a logo change in the admin
      // reaches guest email and documents together.
      brand_logo:normalizeText(brand?.logo_url),
      previous_brand_name:previousBrandName
    }
    if(templateKey==='consultant_alert' && previousBrandName && !subject){
      subject=renderTemplate(String(template.subject || fallbackTemplate.subject),templateVariables)+` (via the ${previousBrandName} website)`
    }
    if(!subject)subject=renderTemplate(String(template.subject || fallbackTemplate.subject),templateVariables)
    if(!body)body=renderTemplate(String(template.body || fallbackTemplate.body),templateVariables)
  }
  const brandCodeForHtml=normalizeText(booking.brand_code) || 'true-travel'
  let renderedHtml=''
  if(isConsultantAlert){
    // The ops alert is built from the booking record itself rather than the
    // editable template, so a field can never be dropped by a template edit.
    const formFields=await getBookingFormFields(brandCodeForHtml,{publicOnly:false})
    const sections=buildConsultantSections(booking,customer,service,brand,formFields)
    const vars=templateVariables as unknown as Record<string,string>
    renderedHtml=renderConsultantAlertHtml(sections,vars,brandCodeForHtml)
    body=renderConsultantAlertText(
      sections,
      `A new ${normalizeText(brand?.name) || 'SkyBook'} booking needs review.`
    )
  }else if(templateKey==='booking_received'){
    renderedHtml=renderBookingReceivedHtml(templateVariables as unknown as Record<string,string>,brandCodeForHtml)
  }
  const emailLog=await queueEmailLog({
    bookingId,
    customerId:String(customer?.id || booking.customer_id || ''),
    recipientEmail,
    templateKey,
    subject,
    body,
    status:'queued',
    metadata:{
      brand_code:brandCodeForHtml,
      source:'system_job',
      job_id:String(job.id || ''),
      delivery_intent:isConsultantAlert ? 'consultant_alert' : 'automatic',
      ...(renderedHtml ? {rendered_html:renderedHtml} : {})
    }
  })
  await dispatchEmailLog(emailLog)
}

const processSystemJob=async(job:Json)=>{
  const jobId=normalizeText(job.id)
  if(!jobId)return null
  await updateSystemJob(jobId,{
    status:'processing',
    started_at:nowIso(),
    attempts:Number(job.attempts || 0) + 1
  })
  try{
    switch(normalizeText(job.job_type)){
      case 'email_notification':
        await performQueuedEmailJob(job)
        break
      case 'operator_settlement_check':
        if(normalizeText(job.booking_id))await maybeCreateAutomatedOfficeSettlement(normalizeText(job.booking_id),safeUuid(job.created_by))
        break
      case 'payment_reminder':
        await performQueuedEmailJob({ ...job, payload:{ ...(job.payload || {}), template_key:'status_changed' } })
        break
      default:
        break
    }
    await updateSystemJob(jobId,{
      status:'completed',
      completed_at:nowIso(),
      result:{ processed_at:nowIso() },
      last_error:null
    })
    return true
  }catch(error){
    const attempts=Number(job.attempts || 0) + 1
    const nextStatus=attempts >= Number(job.max_attempts || 3) ? 'failed' : 'queued'
    await updateSystemJob(jobId,{
      status:nextStatus,
      completed_at:nextStatus==='failed' ? nowIso() : null,
      last_error:error instanceof Error ? error.message : 'System job failed.',
      run_at:nextStatus==='queued' ? addHours(new Date(),1) : job.run_at
    })
    await recordHealthEvent({
      event_type:'job_failure',
      severity:attempts >= Number(job.max_attempts || 3) ? 'critical' : 'error',
      source:'booking-api',
      summary:`System job ${normalizeText(job.job_type) || 'unknown'} failed`,
      detail:error instanceof Error ? error.message : 'System job failed.',
      related_job_id:jobId,
      related_booking_id:normalizeText(job.booking_id) || null,
      metadata:{ attempts, payload:job.payload || {} }
    })
    return false
  }
}

const processDueSystemJobs=async()=>{
  const queueSettings=await getSettingValue('queue',DEFAULT_QUEUE_SETTINGS)
  if((queueSettings as Json).enabled===false)return []
  const jobs=await safeTableSelect<Json>(
    adminClient
      .from('system_jobs')
      .select('*')
      .eq('status','queued')
      .lte('run_at',nowIso())
      .order('priority',{ascending:false})
      .order('run_at',{ascending:true})
      .limit(Number((queueSettings as Json).maxJobsPerSweep || DEFAULT_QUEUE_SETTINGS.maxJobsPerSweep)),
    []
  )
  const processed:string[]=[]
  for(const job of jobs){
    await processSystemJob(job)
    processed.push(String(job.id || ''))
  }
  return processed
}

const insertStatusHistory=async(bookingId:string,fromStatus:string|null,toStatus:string,reason:string,actorLabel:string,actorUserId:string|null=null)=>{
  const { error }=await adminClient.from('booking_status_history').insert({
    booking_id:bookingId,
    from_status:fromStatus,
    to_status:toStatus,
    reason,
    actor_label:actorLabel,
    actor_user_id:actorUserId
  })
  if(error)throw error
}

// A booking whose Payment Process is set (cash, card, EFT, voucher, FOC, invoiced) is fully
// paid — the payment row is settled for the whole booking total, no matter how the money came in.
const SETTLED_PAYMENT_PROCESSES=new Set(['paid','fully_paid','cash','card','eft','voucher','foc','invoiced'])
const isSettledPaymentProcess=(value:unknown)=>SETTLED_PAYMENT_PROCESSES.has(normalizeText(value).toLowerCase())
// The Payment Processes staff pick on the booking form.
const FORM_PAYMENT_PROCESSES=['cash','card','eft','voucher','foc','invoiced']
// Payment Processes that carry no rate: the booking total is 0 and nothing is owed in SkyBook.
// Invoice is billed outside SkyBook (agents and cruise groups); FOC is free of charge.
const ZERO_RATE_PAYMENT_PROCESSES=new Set(['foc','invoiced'])
const isZeroRatePaymentProcess=(value:unknown)=>ZERO_RATE_PAYMENT_PROCESSES.has(normalizeText(value).toLowerCase())
const paymentRowStatusFor=(paymentStatus:string)=>{
  const normalized=normalizeText(paymentStatus).toLowerCase()
  if(isSettledPaymentProcess(normalized))return 'paid'
  if(['partially_paid','refunded','cancelled','failed','pending','authorized','unpaid','invoice'].includes(normalized))return normalized
  return 'pending'
}
const createOrUpdatePayment=async(bookingId:string,paymentStatus:string,amount:number,currencyCode:string,provider='manual_eft')=>{
  const process=normalizeText(paymentStatus).toLowerCase()
  const settled=isSettledPaymentProcess(process)
  const rowStatus=paymentRowStatusFor(process)
  const { data:existing }=await adminClient.from('payments').select('*').eq('booking_id',bookingId).order('created_at',{ascending:true}).limit(1).maybeSingle()
  const previousReceived=Number(existing?.amount_received||0)
  // Settled: the whole booking total counts as received. Otherwise keep whatever was already received.
  const nextReceived=settled ? Math.max(previousReceived,Number(amount||0)) : previousReceived
  const paymentType=FORM_PAYMENT_PROCESSES.includes(process) ? process : ''
  const rowProvider=process==='eft' ? 'manual_eft' : (paymentType ? 'custom' : provider)
  let paymentId=String(existing?.id||'')
  if(existing){
    const { error }=await adminClient.from('payments').update({
      provider:rowProvider,
      status:rowStatus,
      amount,
      amount_received:nextReceived,
      paid_at:rowStatus==='paid' ? (existing.paid_at||nowIso()) : null,
      metadata:{...normalizeJsonRecord(existing.metadata),...(paymentType ? {payment_type:paymentType,payment_process:process} : {})}
    }).eq('id',existing.id)
    if(error)throw error
  }else{
    const { data,error }=await adminClient.from('payments').insert({
      booking_id:bookingId,
      provider:rowProvider,
      status:rowStatus,
      currency_code:currencyCode,
      amount,
      amount_received:nextReceived,
      paid_at:rowStatus==='paid' ? nowIso() : null,
      metadata:{source:'booking-api',...(paymentType ? {payment_type:paymentType,payment_process:process} : {})}
    }).select('id').single()
    if(error)throw error
    paymentId=String(data?.id||'')
  }
  // Settlements made by a Payment Process (not money recorded row by row) follow the process: when
  // staff set or correct the method, the amount it settled is attributed to that method.
  if(settled&&paymentType&&existing?.id){
    const { data:settlements,error:settlementsError }=await adminClient.from('payment_transactions').select('id,raw_payload').eq('payment_id',String(existing.id))
    if(settlementsError)throw settlementsError
    for(const row of settlements || []){
      const rawPayload=normalizeJsonRecord(row.raw_payload)
      if(!SETTLEMENT_TRANSACTION_SOURCES.has(normalizeText(rawPayload.source)) || normalizeText(rawPayload.payment_type)===paymentType)continue
      const { error }=await adminClient.from('payment_transactions').update({
        provider:rowProvider,
        raw_payload:{...rawPayload,payment_type:paymentType,payment_process:process,method_set_at:nowIso()}
      }).eq('id',String(row.id))
      if(error)throw error
    }
  }
  // Record the settlement as a transaction so the Payment Process report shows it by method.
  const delta=Number((nextReceived-previousReceived).toFixed(2))
  if(settled&&delta>0&&paymentId){
    const { error }=await adminClient.from('payment_transactions').insert({
      payment_id:paymentId,
      provider:rowProvider,
      transaction_reference:`PROCESS-${process.toUpperCase()}-${Date.now()}`,
      transaction_type:'manual_payment',
      status:'paid',
      amount:delta,
      currency_code:currencyCode,
      raw_payload:{payment_type:paymentType||process,payment_process:process,source:'payment_process'},
      reconciled_at:nowIso()
    })
    if(error)throw error
  }
  if(paymentId)await syncSplitPaymentMethods(bookingId,paymentId)
}

// Transactions written when a Payment Process settles a booking, rather than money recorded row by row.
const SETTLEMENT_TRANSACTION_SOURCES=new Set(['payment_process','payment_process_backfill','split_payment_repair'])

// The methods a booking was actually paid with, read from its payment transactions.
const paidMethodsOf=async(paymentId:string)=>{
  const { data,error }=await adminClient.from('payment_transactions').select('amount,status,raw_payload').eq('payment_id',paymentId).order('created_at',{ascending:true})
  if(error)throw error
  return [...new Set((data || [])
    .filter(row=>normalizeText(row.status)==='paid' && Number(row.amount || 0)>0)
    .map(row=>normalizeText(normalizeJsonRecord(row.raw_payload).payment_type).toLowerCase())
    .filter(Boolean))]
}

// A booking paid with more than one method is a split payment ("Split · Cash + Card"). The booking
// carries the list of methods, kept in step with its transactions, so the console and reports show it.
const syncSplitPaymentMethods=async(bookingId:string,paymentId:string)=>{
  const methods=await paidMethodsOf(paymentId)
  const booking=await safeMaybeSingle<Json>(adminClient.from('bookings').select('metadata').eq('id',bookingId).maybeSingle())
  if(!booking)return methods
  const metadata=normalizeJsonRecord(booking.metadata)
  const current=normalizeJsonRecord(metadata.split_payment)
  const currentMethods=Array.isArray(current.methods) ? current.methods as string[] : []
  if(methods.length>1){
    if(currentMethods.length===methods.length && methods.every(method=>currentMethods.includes(method)))return methods
    metadata.split_payment={...current,methods,updated_at:nowIso()}
  }else{
    if(!metadata.split_payment)return methods
    delete metadata.split_payment
  }
  const { error }=await adminClient.from('bookings').update({metadata}).eq('id',bookingId)
  if(error)throw error
  return methods
}

const normalizeManualPaymentType=(value:unknown)=>{
  const normalized=normalizeFieldId(value)
  return MANUAL_PAYMENT_TYPES.has(normalized) ? normalized : 'eft'
}

const getProviderForManualPaymentType=(paymentType:string)=>['eft','bank_transfer'].includes(paymentType) ? 'manual_eft' : 'custom'

type BookingPaymentRow={
  payment_type:string
  amount:number
  provider_reference:string
  notes:string
}

// Payment rows from the console: a single "Record payment" entry, or several rows when a guest
// paid with more than one method (split payment).
const normalizeSplitPayments=(input:unknown):BookingPaymentRow[]=>(Array.isArray(input) ? input : []).map(raw=>{
  const row=normalizeJsonRecord(raw)
  return {
    payment_type:normalizeManualPaymentType(row.payment_type || row.type),
    amount:Number(Number(row.amount || row.amount_received || 0).toFixed(2)),
    provider_reference:normalizeText(row.provider_reference || row.reference),
    notes:normalizeText(row.notes)
  }
})

const formatAmount=(value:number)=>Number(value || 0).toFixed(2)

// Every row is checked before anything is written, so a payment is recorded in full or not at all.
//   mode 'settle' — the rows must cover the whole outstanding balance (split payment on the booking form)
//   mode 'upto'   — the rows may cover part of it (Record payment on a booking, e.g. a deposit)
const validateBookingPayments=(rows:BookingPaymentRow[],outstanding:number,{mode='upto',allowOverpayment=false,isFoc=false}:{mode?:'settle'|'upto',allowOverpayment?:boolean,isFoc?:boolean}={})=>{
  if(!rows.length)throw new Error('Add at least one payment.')
  rows.forEach((row,index)=>{
    const label=rows.length>1 ? `Payment ${index+1} (${displayLabel(row.payment_type)})` : `The ${displayLabel(row.payment_type)} payment`
    if(!Number.isFinite(row.amount) || row.amount<=0)throw new Error(`${label} needs an amount greater than zero.`)
  })
  const total=Number(rows.reduce((sum,row)=>sum+row.amount,0).toFixed(2))
  const due=Number(Math.max(0,outstanding).toFixed(2))
  if(allowOverpayment)return total
  if(isFoc)throw new Error('This booking has no rate (FOC or Invoice) — there is nothing to pay in SkyBook.')
  if(due<=0.01)throw new Error('This booking is already fully paid — there is nothing outstanding.')
  if(total>due+0.01){
    throw new Error(`The payments add up to ${formatAmount(total)}, which is more than the ${formatAmount(due)} outstanding. Reduce an amount, or confirm the overpayment.`)
  }
  if(mode==='settle' && total<due-0.01){
    throw new Error(`The split payments add up to ${formatAmount(total)}, but ${formatAmount(due)} is due. Add the remaining ${formatAmount(due-total)} or adjust the amounts.`)
  }
  return total
}

// Records one or more payment rows against a booking in a single step: one payment row holds the
// running total, every method gets its own transaction (so reports count each method), and the
// booking is settled when the payments cover it.
const recordBookingPayments=async(bookingId:string,rows:BookingPaymentRow[],userId:string,{mode='upto',allowOverpayment=false,source='manual_admin_payment'}:{mode?:'settle'|'upto',allowOverpayment?:boolean,source?:string}={})=>{
  const booking=await safeMaybeSingle<Json>(adminClient.from('bookings').select('*').eq('id',bookingId).maybeSingle())
  if(!booking)throw new Error('Booking not found.')
  const existingPayment=await safeMaybeSingle<Json>(
    adminClient.from('payments').select('*').eq('booking_id',bookingId).order('created_at',{ascending:true}).limit(1).maybeSingle()
  )
  const currencyCode=normalizeText(booking.currency_code) || 'NAD'
  const previousReceived=Number(existingPayment?.amount_received || 0)
  const totalAmount=Number(booking.total_amount || existingPayment?.amount || 0)
  const isFoc=isZeroRatePaymentProcess(booking.payment_status) || totalAmount<=0
  const paidNow=validateBookingPayments(rows,totalAmount-previousReceived,{mode,allowOverpayment,isFoc})
  const nextReceived=Number((previousReceived+paidNow).toFixed(2))
  const settled=nextReceived+0.01>=totalAmount && totalAmount>0
  const outstandingAmount=Math.max(0,Number((totalAmount-nextReceived).toFixed(2)))
  const methods=[...new Set(rows.map(row=>row.payment_type))]
  // Earlier payments count too: a deposit in cash finished by card is a split payment.
  const priorMethods=existingPayment?.id ? await paidMethodsOf(String(existingPayment.id)) : []
  const allMethods=[...new Set([...priorMethods,...methods])]
  const knownPrior=previousReceived<=0.01 || priorMethods.length>0
  const singleMethod=allMethods.length===1 && knownPrior && !['other','paid','unrecorded'].includes(allMethods[0]) ? allMethods[0] : ''
  // A booking settled by one method carries that method as its Payment Process; several methods
  // read as a split payment (Paid) with the methods listed on the booking.
  const nextPaymentStatus=settled ? (singleMethod || 'paid') : 'partially_paid'
  const receivedAt=nowIso()
  const rowMeta=rows.map(row=>({
    payment_type:row.payment_type,
    amount:row.amount,
    provider_reference:row.provider_reference,
    notes:row.notes,
    received_at:receivedAt,
    received_by:userId
  }))
  const provider=methods.length===1 ? getProviderForManualPaymentType(methods[0]) : 'custom'
  const paymentPayload={
    booking_id:bookingId,
    provider,
    status:settled ? 'paid' : 'partially_paid',
    currency_code:currencyCode,
    amount:totalAmount || nextReceived,
    amount_received:nextReceived,
    provider_reference:rows[rows.length-1].provider_reference || `MAN-${Date.now()}`,
    paid_at:settled ? receivedAt : (existingPayment?.paid_at || null),
    metadata:{
      ...normalizeJsonRecord(existingPayment?.metadata),
      source,
      latest_manual_payment:rowMeta[rowMeta.length-1],
      ...(rows.length>1 ? {latest_split_payment:rowMeta} : {})
    }
  }
  const payment=existingPayment?.id
    ? await safeMaybeSingle<Json>(adminClient.from('payments').update(paymentPayload).eq('id',String(existingPayment.id)).select().single())
    : await safeMaybeSingle<Json>(adminClient.from('payments').insert(paymentPayload).select().single())
  if(!payment?.id)throw new Error('Unable to record payment.')
  const { data:transactions,error:transactionError }=await adminClient.from('payment_transactions').insert(rows.map((row,index)=>({
    payment_id:String(payment.id),
    provider:getProviderForManualPaymentType(row.payment_type),
    transaction_reference:row.provider_reference || `MAN-${Date.now()}-${index+1}`,
    transaction_type:'manual_payment',
    status:'paid',
    amount:row.amount,
    currency_code:currencyCode,
    raw_payload:{...rowMeta[index],booking_reference:booking.reference,split_part:rows.length>1 ? `${index+1}/${rows.length}` : null},
    reconciled_at:receivedAt
  }))).select()
  if(transactionError)throw transactionError
  const { split_payment:_previousSplit,...existingMetadata }=normalizeJsonRecord(booking.metadata)
  const { error:bookingUpdateError }=await adminClient.from('bookings').update({
    payment_status:nextPaymentStatus,
    amount_due_now:outstandingAmount,
    amount_due_later:0,
    metadata:{
      ...existingMetadata,
      latest_manual_payment:rowMeta[rowMeta.length-1],
      ...(allMethods.length>1 ? {split_payment:{methods:allMethods,updated_at:receivedAt}} : {})
    },
    updated_by:safeUuid(userId)
  }).eq('id',bookingId)
  if(bookingUpdateError)throw bookingUpdateError
  const summary=rows.map(row=>`${displayLabel(row.payment_type)} ${formatAmount(row.amount)}`).join(' + ')
  const heading=rows.length>1 ? 'Split payment recorded' : `Manual ${displayLabel(rows[0].payment_type)} payment recorded`
  await insertStatusHistory(bookingId,String(booking.status),String(booking.status),`${heading}: ${summary} ${currencyCode}`,`admin:${userId}`,userId)
  await createAdminNote({booking_id:bookingId,note:`${heading}: ${summary} ${currencyCode}.${settled ? ' Booking fully paid.' : ` ${formatAmount(outstandingAmount)} ${currencyCode} still outstanding.`}`,is_private:true},userId)
  await syncInvoiceForBooking(bookingId)
  await syncLifecycleTasks(bookingId,userId)
  await syncReconciliationRecordForBooking(bookingId,userId)
  await enqueueSystemJob({
    job_type:'payment_reconciliation',
    job_group:'finance',
    priority:'high',
    booking_id:bookingId,
    related_table:'payments',
    related_id:String(payment.id),
    created_by:userId,
    payload:{ payment_types:methods, parts:rows.length }
  })
  await processDueSystemJobs()
  return { success:true, payment, transactions:transactions || [], transaction:(transactions || [])[0] || null, payment_status:nextPaymentStatus, amount_received:nextReceived, balance_amount:outstandingAmount }
}

// POST admin/bookings/:id/payments — one payment ({payment_type, amount, ...}) or several
// ({payments:[...]}) recorded together.
const createManualBookingPayment=async(bookingId:string,payload:Json,userId:string)=>{
  const rows=Array.isArray(payload.payments) ? normalizeSplitPayments(payload.payments) : normalizeSplitPayments([payload])
  return recordBookingPayments(bookingId,rows,userId,{
    mode:payload.settle===true ? 'settle' : 'upto',
    allowOverpayment:payload.allow_overpayment===true
  })
}

const resolveOutstandingAmounts=(pricing:{
  amountDueNow:number
  amountDueLater:number
},paymentStatus:string)=>{
  const normalized=normalizeText(paymentStatus).toLowerCase()
  if(isSettledPaymentProcess(normalized) || ['refunded','cancelled'].includes(normalized)){
    return { amountDueNow:0, amountDueLater:0 }
  }
  return {
    amountDueNow:Number(pricing.amountDueNow || 0),
    amountDueLater:Number(pricing.amountDueLater || 0)
  }
}

const syncBookingItems=async(bookingId:string,service:{ id:string, name:string },pricing:{
  quantity:number
  subtotalAmount:number
  discountAmount?:number
  adultQuantity?:number
  childQuantity?:number
  adultPrice?:number | null
  childPrice?:number | null
})=>{
  // Clear the previous service line(s) so adult/child splits never stack across edits.
  const deleteServiceLines=await adminClient.from('booking_items').delete().eq('booking_id',bookingId).eq('item_type','service')
  if(deleteServiceLines.error && !['42P01','PGRST205'].includes(String(deleteServiceLines.error.code || '')))throw deleteServiceLines.error
  const adultQty=Math.max(0,Number(pricing.adultQuantity||0))
  const childQty=Math.max(0,Number(pricing.childQuantity||0))
  const adultPrice=pricing.adultPrice!=null ? Number(pricing.adultPrice) : null
  const childPrice=pricing.childPrice!=null ? Number(pricing.childPrice) : null
  const splitPriced=adultPrice!=null && (adultQty+childQty)>0
  // Split-priced services get one line per pax type so invoices read "2 × Adult, 2 × Child".
  // Flat-priced services keep the single blended line they always had.
  const serviceLines=splitPriced
    ? [
        adultQty>0 ? { description:`${service.name} — Adult`, quantity:adultQty, unit_price:Number((adultPrice||0).toFixed(2)), line_total:Number((adultQty*(adultPrice||0)).toFixed(2)) } : null,
        childQty>0 ? { description:`${service.name} — Child (4–12)`, quantity:childQty, unit_price:Number((childPrice||0).toFixed(2)), line_total:Number((childQty*(childPrice||0)).toFixed(2)) } : null
      ].filter(Boolean) as Array<{ description:string, quantity:number, unit_price:number, line_total:number }>
    : [{
        description:service.name,
        quantity:Number(pricing.quantity || 1),
        unit_price:Number((Number(pricing.subtotalAmount || 0) / Math.max(1,Number(pricing.quantity || 1))).toFixed(2)),
        line_total:Number(pricing.subtotalAmount || 0)
      }]
  for(const line of serviceLines){
    const { error }=await adminClient.from('booking_items').insert({
      booking_id:bookingId,
      item_type:'service',
      service_id:service.id,
      ...line,
      metadata:{ source:'booking-api' }
    })
    if(error)throw error
  }
  const discountAmount=Number(pricing.discountAmount || 0)
  const deleteDiscounts=await adminClient.from('booking_items').delete().eq('booking_id',bookingId).eq('item_type','discount')
  if(deleteDiscounts.error && !['42P01','PGRST205'].includes(String(deleteDiscounts.error.code || '')))throw deleteDiscounts.error
  if(discountAmount>0){
    const insertDiscount=await adminClient.from('booking_items').insert({
      booking_id:bookingId,
      item_type:'discount',
      service_id:service.id,
      description:'Booking discount',
      quantity:1,
      unit_price:Number((0-discountAmount).toFixed(2)),
      line_total:Number((0-discountAmount).toFixed(2)),
      metadata:{ source:'booking-api' }
    })
    if(insertDiscount.error && !['42P01','PGRST205'].includes(String(insertDiscount.error.code || '')))throw insertDiscount.error
  }
}

const applyPromotions=async(service:Json,payload:Json,pricingBase:{ totalAmount:number })=>{
  const couponCode=normalizeText(payload.coupon_code).toUpperCase()
  const voucherCode=normalizeText(payload.voucher_code).toUpperCase()
  const agentCode=normalizeText(payload.agent_code).toUpperCase()
  const discounts:{ source_type:string, source_id:string | null, code:string, description:string, amount:number }[]=[]
  let voucherRow:Json | null=null
  let agentRow:Json | null=null
  let couponReserved:{id:string,amount:number}|null=null

  if(couponCode){
    const brandForCoupon=normalizeText(payload.brand_code)||DEFAULT_BOOKING_BRAND
    const serviceIdForCoupon=String((service as Json)?.id || '')||null
    const { data:redeemRows, error:redeemError }=await adminClient.rpc('redeem_coupon',{
      p_code:couponCode, p_brand:brandForCoupon, p_service_id:serviceIdForCoupon
    })
    if(redeemError)throw new Error(redeemError.message)
    const reserved=Array.isArray(redeemRows)?redeemRows[0]:redeemRows
    if(reserved){
      const amount=normalizeDiscountAmount(pricingBase.totalAmount,String(reserved.discount_type || 'percentage'),Number(reserved.discount_value || 0))
      if(amount>0){
        discounts.push({source_type:'coupon',source_id:String(reserved.id),code:couponCode,description:String(reserved.description || `Coupon ${couponCode}`),amount})
        couponReserved={id:String(reserved.id),amount}
      }else{
        await adminClient.rpc('release_coupon',{p_coupon_id:String(reserved.id)})
      }
    }
  }

  if(voucherCode){
    voucherRow=await safeMaybeSingle<Json>(
      adminClient
        .from('vouchers')
        .select('*')
        .eq('code',voucherCode)
        .eq('is_active',true)
        .maybeSingle()
    )
    if(voucherRow){
      const amount=Number(Math.min(pricingBase.totalAmount,Number(voucherRow.remaining_value || 0)).toFixed(2))
      if(amount>0)discounts.push({source_type:'voucher',source_id:String(voucherRow.id),code:voucherCode,description:String(voucherRow.description || `Voucher ${voucherCode}`),amount})
    }
  }

  if(agentCode){
    agentRow=await safeMaybeSingle<Json>(
      adminClient
        .from('agents')
        .select('*')
        .eq('code',agentCode)
        .eq('is_active',true)
        .maybeSingle()
    )
    if(agentRow){
      const commissionAmount=normalizeDiscountAmount(pricingBase.totalAmount,String(agentRow.commission_type || 'percentage'),Number(agentRow.commission_value || 0))
      if(commissionAmount>0)discounts.push({source_type:'agent',source_id:String(agentRow.id),code:agentCode,description:`Agent ${String(agentRow.company_name || agentCode)}`,amount:commissionAmount})
    }
  }

  return {
    discounts,
    totalDiscountAmount:Number(discounts.reduce((sum,item)=>sum+item.amount,0).toFixed(2)),
    voucherRow,
    agentRow,
    couponReserved
  }
}

const CROCKFORD='0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const generateCouponCode=(len=11)=>{
  const bytes=new Uint8Array(len)
  crypto.getRandomValues(bytes)
  let out=''
  for(let i=0;i<len;i++)out+=CROCKFORD[bytes[i]%32]
  return out
}

const brandBookingUrl=async(brandCode:string)=>{
  // The stored value is the FULL booking page URL for the brand
  // (e.g. True Travel -> homepage reservation form, Iventure -> /booking.html).
  const map=await getSettingValue<Record<string,string>>('brand_booking_urls',{})
  const base=normalizeText(map?.[brandCode])
  if(!base)throw new Error(`No booking URL configured for brand ${brandCode}. Set the booking 'brand_booking_urls' setting.`)
  return base
}

const createDiscountQr=async(payload:Json)=>{
  const brand=normalizeText(payload.brand_code)
  if(!['true-travel','iventure'].includes(brand)||isRetiredBrand(brand))throw new Error('A valid brand_code is required.')
  const discountType=normalizeText(payload.discount_type)||'percentage'
  if(!['percentage','fixed'].includes(discountType))throw new Error('discount_type must be percentage or fixed.')
  const discountValue=Number(payload.discount_value||0)
  if(!(discountValue>0))throw new Error('discount_value must be greater than zero.')
  const kind=normalizeText(payload.kind)||'campaign'
  if(!['single_use','campaign'].includes(kind))throw new Error('kind must be single_use or campaign.')
  const maxRedemptions=payload.max_redemptions==null||payload.max_redemptions==='' ? null : Number(payload.max_redemptions)
  if(maxRedemptions!=null&&!(maxRedemptions>0))throw new Error('max_redemptions must be a positive number.')
  const endsAt=normalizeText(payload.ends_at)||null
  const serviceId=normalizeText(payload.service_id)||null
  const label=normalizeText(payload.label)||null

  let code=generateCouponCode()
  for(let attempt=0;attempt<5;attempt++){
    const clash=await safeMaybeSingle<Json>(adminClient.from('coupons').select('id').eq('code',code).maybeSingle())
    if(!clash)break
    code=generateCouponCode()
  }

  const insert=await adminClient.from('coupons').insert({
    code,
    description:label||`${brand} ${discountType==='percentage'?discountValue+'%':discountValue} discount`,
    discount_type:discountType,
    discount_value:discountValue,
    is_active:true,
    is_qr:true,
    kind,
    brand_code:brand,
    service_id:serviceId,
    label,
    usage_limit:kind==='single_use' ? 1 : maxRedemptions,
    usage_count:0,
    ends_at:endsAt
  }).select('*').single()
  if(insert.error)throw new Error(insert.error.message)

  const bookingUrl=await brandBookingUrl(brand)
  const url=`${bookingUrl}${bookingUrl.includes('?')?'&':'?'}promo=${encodeURIComponent(code)}`
  return { coupon:insert.data, code, url }
}

const listDiscountQr=async()=>{
  const rows=await safeTableSelect<Json>(
    adminClient.from('coupons').select('*').eq('is_qr',true).order('created_at',{ascending:false}),
    []
  )
  return { discount_qr:rows }
}

const disableDiscountQr=async(id:string)=>{
  const update=await adminClient.from('coupons').update({is_active:false}).eq('id',id).eq('is_qr',true).select('id').single()
  if(update.error)throw new Error(update.error.message)
  return { success:true }
}

const previewHits=new Map<string,{count:number,reset:number}>()
const previewRateLimited=(ip:string)=>{
  const now=Date.now()
  const slot=previewHits.get(ip)
  if(!slot||now>slot.reset){previewHits.set(ip,{count:1,reset:now+60_000});return false}
  slot.count++
  return slot.count>30 // max 30 previews/min/IP
}

const previewDiscountCode=async(code:string,brand:string)=>{
  const coupon=await safeMaybeSingle<Json>(
    adminClient.from('coupons').select('*').eq('code',normalizeText(code).toUpperCase()).eq('is_active',true).maybeSingle()
  )
  if(!coupon)return { valid:false }
  if(normalizeText(coupon.brand_code)!==brand)return { valid:false }
  if(coupon.ends_at&&new Date(String(coupon.ends_at)).getTime()<=Date.now())return { valid:false }
  if(coupon.usage_limit!=null&&Number(coupon.usage_count||0)>=Number(coupon.usage_limit))return { valid:false }
  let serviceSlug:string|null=null
  if(coupon.service_id){
    const svc=await safeMaybeSingle<Json>(adminClient.from('services').select('slug').eq('id',String(coupon.service_id)).maybeSingle())
    serviceSlug=svc?svc.slug as string:null
  }
  return {
    valid:true,
    discount_type:String(coupon.discount_type||'percentage'),
    discount_value:Number(coupon.discount_value||0),
    label:String(coupon.description||coupon.label||'Discount'),
    service_slug:serviceSlug
  }
}

type BookingDiscountInput={
  source_type:string
  source_id:string | null
  code:string
  description:string
  amount:number
  discount_type?:string | null
  discount_value?:number | null
  consultant_comment?:string
  created_by?:string | null
}

const maybeCreateBookingDiscounts=async(bookingId:string,discounts:BookingDiscountInput[])=>{
  if(!discounts.length)return
  const { error }=await adminClient.from('booking_discounts').insert(discounts.map(discount=>({
    booking_id:bookingId,
    source_type:discount.source_type,
    source_id:discount.source_id,
    code:discount.code,
    description:discount.description,
    amount:discount.amount,
    discount_type:discount.discount_type || null,
    discount_value:discount.discount_value ?? null,
    consultant_comment:discount.consultant_comment || null,
    created_by:safeUuid(discount.created_by)
  })))
  if(error && !['42P01','PGRST205'].includes(String(error.code || '')))throw error
}

const getStoredBookingDiscountRows=async(bookingId:string)=>safeTableSelect<Json>(
  adminClient
    .from('booking_discounts')
    .select('*')
    .eq('booking_id',bookingId),
  []
)

const normalizeStoredBookingDiscountAmount=(row:Json,baseTotal:number)=>{
  const discountType=normalizeText(row.discount_type)
  const discountValue=Number(row.discount_value || 0)
  if(discountType&&discountValue>0)return normalizeDiscountAmount(baseTotal,discountType,discountValue)
  return Number(Math.min(baseTotal,Number(row.amount || 0)).toFixed(2))
}

const syncStoredBookingDiscountAmounts=async(bookingId:string,baseTotal:number)=>{
  const rows=await getStoredBookingDiscountRows(bookingId)
  let total=0
  for(const row of rows){
    const amount=normalizeStoredBookingDiscountAmount(row,baseTotal)
    total+=amount
    if(row.id&&Math.abs(Number(row.amount || 0)-amount)>=0.01){
      await adminClient.from('booking_discounts').update({ amount }).eq('id',String(row.id))
    }
  }
  return Number(Math.min(baseTotal,total).toFixed(2))
}

const maybeApplyVoucherRedemption=async(bookingId:string,voucherRow:Json | null,amount:number)=>{
  if(!voucherRow||amount<=0)return
  const voucherId=String(voucherRow.id || '')
  if(!voucherId)return
  const insertResult=await adminClient.from('voucher_redemptions').insert({
    voucher_id:voucherId,
    booking_id:bookingId,
    amount
  })
  if(insertResult.error && !['42P01','PGRST205','23505'].includes(String(insertResult.error.code || '')))throw insertResult.error
  const nextRemaining=Math.max(0,Number(voucherRow.remaining_value || 0)-amount)
  const updateResult=await adminClient.from('vouchers').update({remaining_value:nextRemaining}).eq('id',voucherId)
  if(updateResult.error && !['42P01','PGRST205'].includes(String(updateResult.error.code || '')))throw updateResult.error
}

const maybeLinkBookingAgent=async(bookingId:string,agentRow:Json | null,commissionAmount:number)=>{
  if(!agentRow)return
  const { error }=await adminClient.from('booking_agents').upsert({
    booking_id:bookingId,
    agent_id:agentRow.id,
    commission_amount:commissionAmount
  },{ onConflict:'booking_id' })
  if(error && !['42P01','PGRST205'].includes(String(error.code || '')))throw error
}

const maybeLinkBookingOperator=async(bookingId:string,operatorRow:Json | null,commissionAmount:number)=>{
  if(!operatorRow)return
  const { error }=await adminClient.from('booking_operators').upsert({
    booking_id:bookingId,
    operator_id:operatorRow.id,
    commission_amount:commissionAmount
  },{ onConflict:'booking_id' })
  if(error && !['42P01','PGRST205'].includes(String(error.code || '')))throw error
}

const syncBookingOperatorAssignmentAmount=async(bookingId:string,totalAmount:number)=>{
  const assignment=await safeMaybeSingle<Json>(
    adminClient.from('booking_operators').select('id,operator_id').eq('booking_id',bookingId).maybeSingle()
  )
  if(!assignment?.operator_id)return 0
  const operator=await safeMaybeSingle<Json>(
    adminClient.from('operators').select('*').eq('id',String(assignment.operator_id)).maybeSingle()
  )
  if(!operator)return 0
  const commissionAmount=normalizeDiscountAmount(Number(totalAmount || 0),String(operator.commission_type || 'percentage'),Number(operator.commission_value || 0))
  const { error }=await adminClient.from('booking_operators').update({ commission_amount:commissionAmount }).eq('id',String(assignment.id))
  if(error && !['42P01','PGRST205'].includes(String(error.code || '')))throw error
  return commissionAmount
}

const upsertBookingAgentAssignment=async(payload:Json,userId:string)=>{
  const bookingId=normalizeText(payload.booking_id)
  if(!bookingId)throw new Error('Booking is required for selling partner assignment.')
  const booking=await safeMaybeSingle<Json>(adminClient.from('bookings').select('id,status,total_amount,metadata').eq('id',bookingId).maybeSingle())
  if(!booking)throw new Error('Booking not found.')
  const agentId=normalizeText(payload.agent_id)
  if(!agentId){
    const deleteResult=await adminClient.from('booking_agents').delete().eq('booking_id',bookingId)
    if(deleteResult.error && !['42P01','PGRST205'].includes(String(deleteResult.error.code || '')))throw deleteResult.error
    await insertStatusHistory(bookingId,String(booking.status || ''),String(booking.status || ''),'Selling partner cleared',`admin:${userId}`,userId)
    await maybeCreateAutomatedOfficeSettlement(bookingId,userId)
    await syncReconciliationRecordForBooking(bookingId,userId)
    return { success:true, cleared:true }
  }
  const agent=await safeMaybeSingle<Json>(adminClient.from('agents').select('*').eq('id',agentId).maybeSingle())
  if(!agent)throw new Error('Selling partner not found.')
  const explicitCommission=Number(payload.commission_amount || 0)
  const commissionAmount=explicitCommission>0
    ? explicitCommission
    : normalizeDiscountAmount(Number(booking.total_amount || 0),String(agent.commission_type || 'percentage'),Number(agent.commission_value || 0))
  await maybeLinkBookingAgent(bookingId,agent,commissionAmount)
  await insertStatusHistory(bookingId,String(booking.status || ''),String(booking.status || ''),`Selling partner assigned to ${normalizeText(agent.company_name) || 'partner'}`,`admin:${userId}`,userId)
  await maybeCreateAutomatedOfficeSettlement(bookingId,userId)
  await syncReconciliationRecordForBooking(bookingId,userId)
  return { success:true, agent_id:agentId, commission_amount:commissionAmount }
}

const upsertBookingOperatorAssignment=async(payload:Json,userId:string)=>{
  const bookingId=normalizeText(payload.booking_id)
  if(!bookingId)throw new Error('Booking is required for operator assignment.')
  const booking=await safeMaybeSingle<Json>(adminClient.from('bookings').select('id,status,total_amount').eq('id',bookingId).maybeSingle())
  if(!booking)throw new Error('Booking not found.')
  const operatorId=normalizeText(payload.operator_id)
  if(!operatorId){
    const deleteResult=await adminClient.from('booking_operators').delete().eq('booking_id',bookingId)
    if(deleteResult.error && !['42P01','PGRST205'].includes(String(deleteResult.error.code || '')))throw deleteResult.error
    await insertStatusHistory(bookingId,String(booking.status || ''),String(booking.status || ''),'Operator assignment cleared',`admin:${userId}`,userId)
    await syncLifecycleTasks(bookingId,userId)
    return { success:true, cleared:true }
  }
  const operator=await safeMaybeSingle<Json>(adminClient.from('operators').select('*').eq('id',operatorId).maybeSingle())
  if(!operator)throw new Error('Operator not found.')
  const explicitCommission=Number(payload.commission_amount || 0)
  const commissionAmount=explicitCommission>0
    ? explicitCommission
    : normalizeDiscountAmount(Number(booking.total_amount || 0),String(operator.commission_type || 'percentage'),Number(operator.commission_value || 0))
  await maybeLinkBookingOperator(bookingId,operator,commissionAmount)
  await insertStatusHistory(bookingId,String(booking.status || ''),String(booking.status || ''),`Operator assigned to ${normalizeText(operator.company_name) || 'operator'}`,`admin:${userId}`,userId)
  await syncLifecycleTasks(bookingId,userId)
  await maybeCreateAutomatedOfficeSettlement(bookingId,userId)
  await syncReconciliationRecordForBooking(bookingId,userId)
  await enqueueSystemJob({
    job_type:'operator_settlement_check',
    job_group:'finance',
    priority:'high',
    booking_id:bookingId,
    created_by:userId
  })
  return { success:true, operator_id:operatorId, commission_amount:commissionAmount }
}

const createAdminNote=async(payload:Json,userId:string)=>{
  const bookingId=normalizeText(payload.booking_id)
  const note=normalizeText(payload.note)
  if(!note)throw new Error('A note is required.')
  const booking=bookingId
    ? await safeMaybeSingle<Json>(adminClient.from('bookings').select('id,customer_id').eq('id',bookingId).maybeSingle())
    : null
  if(bookingId && !booking)throw new Error('Booking not found.')
  const { data,error }=await adminClient.from('admin_notes').insert({
    booking_id:bookingId || null,
    customer_id:booking?.customer_id || null,
    admin_user_id:userId,
    note,
    is_private:payload.is_private!==false
  }).select().single()
  if(error)throw error
  return { success:true, note:data }
}

const upsertDutyAssignment=async(payload:Json,userId:string)=>{
  const targetUserId=normalizeText(payload.user_id)
  const weekStart=normalizeText(payload.week_start)
  const duty=normalizeText(payload.duty)
  if(!targetUserId)throw new Error('Select a staff member.')
  if(!weekStart)throw new Error('Select a week (Monday date).')
  if(!['bookings','client_operator'].includes(duty))throw new Error('Select a valid duty.')
  const { data,error }=await adminClient.from('staff_duty_assignments')
    .upsert({ user_id:targetUserId, week_start:weekStart, duty, assigned_by:safeUuid(userId) },{onConflict:'user_id,week_start,duty'})
    .select()
    .single()
  if(error)throw new Error(error.message||'Could not save the duty assignment.')
  return { success:true, assignment:data }
}

const deleteDutyAssignment=async(id:string)=>{
  const { error }=await adminClient.from('staff_duty_assignments').delete().eq('id',id)
  if(error)throw new Error(error.message||'Could not remove the duty assignment.')
  return { success:true }
}

// Guides and skippers offered on the booking form. Adding a name already on the list (in any case)
// brings it back if it was retired, rather than creating a second entry.
const CREW_MEMBER_ROLES=new Set(['guide','skipper'])
const saveCrewMember=async(payload:Json,userId:string)=>{
  const name=normalizeText(payload.name).replace(/\s+/g,' ')
  const role=normalizeText(payload.role).toLowerCase()
  if(!CREW_MEMBER_ROLES.has(role))throw new Error('Choose guide or skipper.')
  if(!name)throw new Error(`Enter the ${role}'s name.`)
  if(name.length>80)throw new Error('That name is too long.')
  if(/[,;/]/.test(name))throw new Error('Enter one name at a time — no commas or slashes.')
  const { data:rows,error }=await adminClient.from('crew_members').select('*').eq('role',role)
  if(error)throw new Error(error.message||`Could not load the ${role}s.`)
  const match=(rows || []).find(row=>normalizeText(row.name).toLowerCase()===name.toLowerCase())
  if(match?.is_active)return { success:true, crew_member:match, existing:true }
  const { data,error:saveError }=match
    ? await adminClient.from('crew_members').update({ is_active:true, updated_at:nowIso() }).eq('id',String(match.id)).select().single()
    : await adminClient.from('crew_members').insert({ name, role, created_by:safeUuid(userId) }).select().single()
  if(saveError)throw new Error(saveError.message||`Could not save the ${role}.`)
  return { success:true, crew_member:data, reactivated:Boolean(match) }
}

// Retire someone who has left (or bring them back). Their name stays on past bookings and in reports.
const updateCrewMember=async(id:string,payload:Json)=>{
  if(typeof payload.is_active!=='boolean')throw new Error('Nothing to change.')
  const { data,error }=await adminClient.from('crew_members').update({ is_active:payload.is_active, updated_at:nowIso() }).eq('id',id).select().single()
  if(error)throw new Error(error.message||'Could not update the list.')
  return { success:true, crew_member:data }
}

// A launch booked on the Guides report: a guide running their own launch on a day's AM or PM trip. It
// counts as a skipper trip for that person and is not tied to a booking. One per person, day and trip.
const saveCrewLaunch=async(payload:Json,userId:string)=>{
  const personName=normalizeText(payload.person_name).replace(/\s+/g,' ')
  const tripDate=normalizeText(payload.trip_date)
  const tripSlot=normalizeText(payload.trip_slot).toLowerCase()
  const note=normalizeText(payload.note).slice(0,500)
  if(!personName)throw new Error('Choose who ran the launch.')
  if(personName.length>80)throw new Error('That name is too long.')
  if(!/^\d{4}-\d{2}-\d{2}$/.test(tripDate)||Number.isNaN(Date.parse(`${tripDate}T00:00:00Z`)))throw new Error('Choose the date of the launch.')
  if(!['am','pm'].includes(tripSlot))throw new Error('Choose the AM or PM trip.')
  const { data,error }=await adminClient.from('crew_launches')
    .insert({ person_name:personName, trip_date:tripDate, trip_slot:tripSlot, note, created_by:safeUuid(userId) })
    .select()
    .single()
  if(error){
    if(isUniqueViolation(error))throw new Error(`${personName} already has a launch on the ${tripSlot.toUpperCase()} trip that day.`)
    throw new Error(error.message||'Could not book the launch.')
  }
  return { launch:data }
}

const deleteCrewLaunch=async(id:string)=>{
  const { data,error }=await adminClient.from('crew_launches').delete().eq('id',id).select('id')
  if(error)throw new Error(error.message||'Could not remove the launch.')
  if(!data?.length)throw new Error('That launch was already removed.')
  return { success:true }
}

const buildLifecycleTaskBlueprints=(booking:Json,{ hasOperator, hasResources }:{ hasOperator:boolean, hasResources:boolean })=>{
  const status=normalizeText(booking.status)
  const paymentStatus=normalizeText(booking.payment_status)
  const outstanding=Math.max(0,Number(booking.amount_due_now || 0) + Number(booking.amount_due_later || 0))
  const preferredDate=parseDateValue(String(booking.preferred_date || ''))
  const now=new Date()
  const blueprints:{
    auto_key:string
    task_type:string
    title:string
    description:string
    team:string
    priority:'low'|'normal'|'high'|'critical'
    due_at:string | null
    sort_order:number
  }[]=[]

  if(status==='provisional'){
    blueprints.push({
      auto_key:'follow_up_review',
      task_type:'follow_up',
      title:'Review booking and confirm guest expectations',
      description:'Validate service details, guest notes, and brand source before moving the booking forward.',
      team:'reservations',
      priority:'high',
      due_at:addHours(now,6),
      sort_order:10
    })
  }

  // A "chase outstanding payment" task is only about the balance, not which payment_status string is
  // set — under the new method-only model, an unpaid booking simply has payment_status:'' (blank),
  // which doesn't need special-casing here: any outstanding balance warrants the task.
  if(outstanding>0 && !['cancelled','refunded'].includes(status)){
    blueprints.push({
      auto_key:'payment_chase',
      task_type:'payment_chase',
      title:'Chase outstanding payment',
      description:`Outstanding balance of ${outstanding.toFixed(2)} is still open on the booking.`,
      team:'finance',
      priority:'high',
      due_at:addHours(now,12),
      sort_order:20
    })
  }

  if(status==='finalised' && !hasOperator){
    blueprints.push({
      auto_key:'supplier_confirm',
      task_type:'supplier_confirm',
      title:'Assign and confirm operator',
      description:'The booking is confirmed but no operator has been assigned yet.',
      team:'supplier_management',
      priority:'critical',
      due_at:preferredDate ? addHours(preferredDate,-24) : addHours(now,8),
      sort_order:30
    })
  }

  if(status==='finalised' && preferredDate && !hasResources){
    blueprints.push({
      auto_key:'pickup_reconfirm',
      task_type:'pickup_reconfirm',
      title:'Reconfirm pickup and resources',
      description:'Verify driver, vehicle, guide, and pickup notes before the tour departs.',
      team:'operations',
      priority:'high',
      due_at:addHours(preferredDate,-18),
      sort_order:40
    })
  }

  if(['refunded','cancelled'].includes(status) || paymentStatus==='refunded'){
    blueprints.push({
      auto_key:'refund_review',
      task_type:'refund_review',
      title:'Review refund and cancellation trail',
      description:'Confirm finance entries, guest communication, and settlement impact.',
      team:'finance',
      priority:'normal',
      due_at:addHours(now,24),
      sort_order:50
    })
  }

  return blueprints
}

const syncLifecycleTasks=async(bookingId:string,userId:string | null='')=>{
  const booking=await safeMaybeSingle<Json>(
    adminClient
      .from('bookings')
      .select('id,status,payment_status,preferred_date,amount_due_now,amount_due_later')
      .eq('id',bookingId)
      .maybeSingle()
  )
  if(!booking)return []
  const [assignment,allocations,existingTasks]=await Promise.all([
    safeMaybeSingle<Json>(adminClient.from('booking_operators').select('id').eq('booking_id',bookingId).maybeSingle()),
    safeTableSelect<Json>(adminClient.from('resource_allocations').select('id').eq('booking_id',bookingId),[]),
    safeTableSelect<Json>(adminClient.from('booking_tasks').select('*').eq('booking_id',bookingId),[])
  ])
  const desired=buildLifecycleTaskBlueprints(booking,{
    hasOperator:Boolean(assignment?.id),
    hasResources:allocations.length>0
  })
  const desiredKeys=new Set(desired.map(item=>item.auto_key))
  const existingByKey=new Map(existingTasks.map(task=>[normalizeText(task.metadata?.auto_key),task]))

  for(const task of desired){
    const existingTask=existingByKey.get(task.auto_key)
    if(existingTask){
      if(normalizeText(existingTask.status)==='cancelled'){
        const reopenResult=await adminClient.from('booking_tasks').update({
          status:'open',
          due_at:task.due_at,
          team:task.team,
          priority:task.priority,
          title:task.title,
          description:task.description,
          updated_by:safeUuid(userId)
        }).eq('id',existingTask.id)
        if(reopenResult.error && !['42P01','PGRST205'].includes(String(reopenResult.error.code || '')))throw reopenResult.error
      }
      continue
    }
    const insertResult=await adminClient.from('booking_tasks').insert({
      booking_id:bookingId,
      task_type:task.task_type,
      title:task.title,
      description:task.description,
      team:task.team,
      priority:task.priority,
      status:'open',
      due_at:task.due_at,
      sort_order:task.sort_order,
      metadata:{ auto_generated:true, auto_key:task.auto_key },
      created_by:safeUuid(userId),
      updated_by:safeUuid(userId)
    })
    if(insertResult.error && !['42P01','PGRST205'].includes(String(insertResult.error.code || '')))throw insertResult.error
  }

  for(const task of existingTasks){
    const autoKey=normalizeText(task.metadata?.auto_key)
    if(!autoKey || task.metadata?.auto_generated!==true)continue
    if(desiredKeys.has(autoKey))continue
    if(normalizeText(task.status)!=='open')continue
    const cancelResult=await adminClient.from('booking_tasks').update({
      status:'cancelled',
      completed_at:nowIso(),
      completed_by:safeUuid(userId),
      updated_by:safeUuid(userId)
    }).eq('id',task.id)
    if(cancelResult.error && !['42P01','PGRST205'].includes(String(cancelResult.error.code || '')))throw cancelResult.error
  }

  return desired
}

const createBookingTask=async(payload:Json,userId:string)=>{
  const bookingId=normalizeText(payload.booking_id)
  if(!bookingId)throw new Error('Booking is required for task creation.')
  const { data:task,error }=await adminClient.from('booking_tasks').insert({
    booking_id:bookingId,
    task_type:normalizeText(payload.task_type) || 'follow_up',
    title:normalizeText(payload.title),
    description:normalizeText(payload.description),
    team:normalizeText(payload.team) || 'reservations',
    priority:normalizeText(payload.priority) || 'normal',
    status:normalizeText(payload.status) || 'open',
    due_at:payload.due_at || null,
    sort_order:Number(payload.sort_order || 0),
    assigned_user_id:safeUuid(payload.assigned_user_id),
    metadata:typeof payload.metadata==='object' && payload.metadata ? payload.metadata : {},
    created_by:safeUuid(userId),
    updated_by:safeUuid(userId),
    completed_at:normalizeText(payload.status)==='done' ? nowIso() : null,
    completed_by:normalizeText(payload.status)==='done' ? safeUuid(userId) : null
  }).select().single()
  if(error)throw error
  return { success:true, task }
}

const updateBookingTask=async(taskId:string,payload:Json,userId:string)=>{
  const updatePayload:Json={ updated_by:safeUuid(userId) }
  if(Object.prototype.hasOwnProperty.call(payload,'title'))updatePayload.title=normalizeText(payload.title)
  if(Object.prototype.hasOwnProperty.call(payload,'description'))updatePayload.description=normalizeText(payload.description)
  if(Object.prototype.hasOwnProperty.call(payload,'team'))updatePayload.team=normalizeText(payload.team)
  if(Object.prototype.hasOwnProperty.call(payload,'priority'))updatePayload.priority=normalizeText(payload.priority)
  if(Object.prototype.hasOwnProperty.call(payload,'due_at'))updatePayload.due_at=payload.due_at || null
  if(Object.prototype.hasOwnProperty.call(payload,'assigned_user_id'))updatePayload.assigned_user_id=safeUuid(payload.assigned_user_id)
  if(Object.prototype.hasOwnProperty.call(payload,'status')){
    updatePayload.status=normalizeText(payload.status) || 'open'
    updatePayload.completed_at=normalizeText(payload.status)==='done' ? nowIso() : null
    updatePayload.completed_by=normalizeText(payload.status)==='done' ? safeUuid(userId) : null
  }
  const { data:task,error }=await adminClient.from('booking_tasks').update(updatePayload).eq('id',taskId).select().single()
  if(error)throw error
  return { success:true, task }
}

const logBookingDocument=async(payload:Json,userId:string)=>{
  return createStoredBookingDocument(payload,userId)
}

const createPortalRequest=async(payload:Json,userId:string)=>{
  const bookingId=normalizeText(payload.booking_id)
  if(!bookingId)throw new Error('Booking is required for portal requests.')
  const { data:portalRequest,error }=await adminClient.from('booking_portal_requests').insert({
    booking_id:bookingId,
    request_type:normalizeText(payload.request_type) || 'request_change',
    status:normalizeText(payload.status) || 'open',
    message:normalizeText(payload.message),
    attachment_url:normalizeText(payload.attachment_url) || null,
    metadata:typeof payload.metadata==='object' && payload.metadata ? payload.metadata : {},
    created_by:safeUuid(userId)
  }).select().single()
  if(error)throw error
  return { success:true, portal_request:portalRequest }
}

const syncInvoiceForBooking=async(bookingId:string)=>{
  const booking=await safeMaybeSingle<Json>(
    adminClient
      .from('bookings')
      .select('id,reference,brand_code,status,payment_status,preferred_date,subtotal_amount,tax_amount,service_fee_amount,total_amount,currency_code,amount_due_now,amount_due_later,service_id,quantity,adult_quantity,child_quantity')
      .eq('id',bookingId)
      .maybeSingle()
  )
  if(!booking)return
  const service=await safeMaybeSingle<Json>(adminClient.from('services').select('name,adult_price,child_price').eq('id',booking.service_id).maybeSingle())
  const existingInvoice=await safeMaybeSingle<{ invoice_number:string, issued_at:string | null }>(adminClient.from('invoices').select('invoice_number,issued_at').eq('booking_id',bookingId).maybeSingle())
  const brandProfile=await getBrandByCode(normalizeText(booking.brand_code) || 'true-travel')
  const invoicePrefix=normalizeInvoicePrefix(brandProfile.invoice_prefix || brandProfile.booking_prefix || 'SB','SB')
  const invoiceNumber=normalizeText(existingInvoice?.invoice_number) || await reserveInvoiceNumber('guest_invoice',normalizeText(booking.brand_code) || 'true-travel',invoicePrefix,bookingId)
  const invoiceStatus=['paid','cash','card','eft','voucher'].includes(String(booking.payment_status))
    ? 'paid'
    : String(booking.payment_status)==='partially_paid'
      ? 'partially_paid'
      : String(booking.status)==='cancelled'
        ? 'cancelled'
        : 'issued'
  const invoicePayload={
    booking_id:bookingId,
    invoice_number:invoiceNumber,
    status:invoiceStatus,
    issued_at:existingInvoice?.issued_at || nowIso(),
    due_at:booking.preferred_date || null,
    currency_code:String(booking.currency_code || 'NAD'),
    subtotal_amount:Number(booking.subtotal_amount || 0),
    tax_amount:Number(booking.tax_amount || 0),
    total_amount:Number(booking.total_amount || 0),
    balance_amount:['paid','cash','card','eft','voucher'].includes(String(booking.payment_status))
      ? 0
      : Number((Number(booking.amount_due_now || 0) + Number(booking.amount_due_later || 0) || Number(booking.total_amount || 0))),
    metadata:{ source:'booking-api', brand_code:booking.brand_code, invoice_prefix:invoicePrefix }
  }
  const { data:invoice,error:invoiceError }=await adminClient.from('invoices').upsert(invoicePayload,{ onConflict:'booking_id' }).select().single()
  if(invoiceError && !['42P01','PGRST205'].includes(String(invoiceError.code || '')))throw invoiceError
  if(!invoice?.id)return
  await adminClient.from('invoice_items').delete().eq('invoice_id',invoice.id)
  const discountAmount=Number(Math.max(0,Number(booking.subtotal_amount || 0)+Number(booking.tax_amount || 0)+Number(booking.service_fee_amount || 0)-Number(booking.total_amount || 0)).toFixed(2))
  // Split the service line into Adult / Child rows when the per-pax prices reconstruct the stored
  // subtotal exactly. The exact-match guard keeps overridden or discounted bookings on a single
  // blended line so the invoice items always sum to subtotal_amount.
  const invAdultQty=Number(booking.adult_quantity || 0)
  const invChildQty=Number(booking.child_quantity || 0)
  const invAdultPrice=service?.adult_price!=null ? Number(service.adult_price) : null
  const invChildPrice=service?.child_price!=null ? Number(service.child_price) : null
  const invSplitSubtotal=invAdultPrice!=null ? Number(((invAdultQty*(invAdultPrice||0))+(invChildQty*(invChildPrice||0))).toFixed(2)) : null
  const invUseSplit=invAdultPrice!=null && (invAdultQty+invChildQty)>0 && Math.abs(Number(invSplitSubtotal||0)-Number(booking.subtotal_amount||0))<0.01
  const serviceInvoiceLines=invUseSplit
    ? [
        invAdultQty>0 ? { invoice_id:invoice.id, description:`${String(service?.name || 'Booking service')} — Adult`, quantity:invAdultQty, unit_price:Number((invAdultPrice||0).toFixed(2)), line_total:Number((invAdultQty*(invAdultPrice||0)).toFixed(2)), metadata:{ booking_reference:booking.reference } } : null,
        invChildQty>0 ? { invoice_id:invoice.id, description:`${String(service?.name || 'Booking service')} — Child (4–12)`, quantity:invChildQty, unit_price:Number((invChildPrice||0).toFixed(2)), line_total:Number((invChildQty*(invChildPrice||0)).toFixed(2)), metadata:{ booking_reference:booking.reference } } : null
      ].filter(Boolean) as Array<Record<string,unknown>>
    : [{
        invoice_id:invoice.id,
        description:String(service?.name || 'Booking service'),
        quantity:Number(booking.quantity || 1),
        unit_price:Number(booking.subtotal_amount || 0) / Math.max(1,Number(booking.quantity || 1)),
        line_total:Number(booking.subtotal_amount || 0),
        metadata:{ booking_reference:booking.reference }
      }]
  const invoiceItems=[
    ...serviceInvoiceLines,
    ...(discountAmount>0 ? [{
      invoice_id:invoice.id,
      description:'Booking discount',
      quantity:1,
      unit_price:Number((0-discountAmount).toFixed(2)),
      line_total:Number((0-discountAmount).toFixed(2)),
      metadata:{ booking_reference:booking.reference, item_type:'discount' }
    }] : [])
  ]
  const insertResult=await adminClient.from('invoice_items').insert(invoiceItems)
  if(insertResult.error && !['42P01','PGRST205'].includes(String(insertResult.error.code || '')))throw insertResult.error
}

const issueClientInvoice=async(bookingId:string,userId:string)=>{
  await syncInvoiceForBooking(bookingId)
  const invoice=await safeMaybeSingle<Json>(adminClient.from('invoices').select('*').eq('booking_id',bookingId).maybeSingle())
  if(!invoice)throw new Error('Unable to create client invoice for this booking.')
  const documentResult=await createStoredBookingDocument({
    booking_id:bookingId,
    document_type:'guest_invoice',
    title:'Client Invoice',
    document_number:normalizeText(invoice.invoice_number),
    summary:'Client invoice issued from SkyBook.',
    metadata:{
      invoice_id:invoice.id,
      generated_in:'client_invoice_action'
    }
  },userId)
  return { success:true, invoice, ...documentResult }
}

const maybeAllocateResources=async(bookingId:string,serviceId:string,preferredDate:string,quantity:number)=>{
  if(!preferredDate)return
  const links=await safeTableSelect<Json>(
    adminClient.from('service_resources').select('resource_id,allocation_mode,quantity_required').eq('service_id',serviceId),
    []
  )
  if(!links.length)return
  await adminClient.from('resource_allocations').delete().eq('booking_id',bookingId)
  const rows=links.map(link=>({
    booking_id:bookingId,
    service_id:serviceId,
    resource_id:link.resource_id,
    allocation_date:preferredDate,
    allocated_quantity:String(link.allocation_mode)==='per_person'
      ? Math.max(1,quantity) * Math.max(1,Number(link.quantity_required || 1))
      : Math.max(1,Number(link.quantity_required || 1)),
    status:'reserved',
    metadata:{ source:'booking-api' }
  }))
  const { error }=await adminClient.from('resource_allocations').insert(rows)
  if(error && !['42P01','PGRST205'].includes(String(error.code || '')))throw error
}

const UUID_RE=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const resolveBookingByIdOrReference=async(value:string):Promise<Json>=>{
  const raw=String(value||'').trim()
  if(!raw)throw new Error('A booking ID or reference is required.')
  if(UUID_RE.test(raw)){
    const byId=await safeMaybeSingle<Json>(adminClient.from('bookings').select('*').eq('id',raw).maybeSingle())
    if(byId)return byId
  }
  const byRef=await safeMaybeSingle<Json>(adminClient.from('bookings').select('*').ilike('reference',raw).maybeSingle())
  if(byRef)return byRef
  throw new Error(`No booking found for "${raw}".`)
}
const createRefund=async(bookingIdOrRef:string,payload:Json,userId:string)=>{
  const booking=await resolveBookingByIdOrReference(bookingIdOrRef)
  const bookingId=String(booking.id)
  const payment=await safeMaybeSingle<Json>(adminClient.from('payments').select('*').eq('booking_id',bookingId).maybeSingle())
  const amountPaid=Number(Math.max(0,Number(payment?.amount_received || payment?.amount || 0)))
  const requested=Math.max(0,Number(payload.amount || booking.total_amount || 0))
  if(amountPaid<=0)throw new Error('Nothing has been paid on this booking, so there is nothing to refund.')
  const amount=Number(Math.min(requested,amountPaid).toFixed(2))
  const { data:refund,error }=await adminClient.from('refunds').insert({
    booking_id:bookingId,
    payment_id:payment?.id || null,
    amount,
    currency_code:String(booking.currency_code || 'NAD'),
    status:'processed',
    reason:normalizeText(payload.reason) || 'Refund processed in admin',
    processed_at:nowIso(),
    metadata:{ actor_user_id:userId }
  }).select().single()
  if(error)throw error
  await adminClient.from('bookings').update({
    status:'refunded',
    payment_status:'refunded',
    updated_by:userId
  }).eq('id',bookingId)
  if(payment?.id){
    await adminClient.from('payments').update({
      status:'refunded',
      amount_received:Number(Math.max(0,Number(payment.amount_received || 0)-amount).toFixed(2))
    }).eq('id',payment.id)
  }
  await insertStatusHistory(bookingId,String(booking.status), 'refunded','Refund processed',`admin:${userId}`,userId)
  await syncInvoiceForBooking(bookingId)
  await syncLifecycleTasks(bookingId,userId)
  await syncReconciliationRecordForBooking(bookingId,userId)
  return { success:true, refund }
}

const repriceBookingFromStoredDiscounts=async(bookingId:string,userId:string)=>{
  const booking=await safeMaybeSingle<Json>(
    adminClient
      .from('bookings')
      .select('id,brand_code,service_id,quantity,adult_quantity,child_quantity,payment_status,currency_code')
      .eq('id',bookingId)
      .maybeSingle()
  )
  if(!booking)throw new Error('Booking not found.')
  const service=(await fetchServices({ includeInactive:true, brandCode:normalizeText(booking.brand_code) || '' }))
    .find(item=>String(item.id)===String(booking.service_id))
  if(!service)throw new Error('Service not found.')
  const settings=await getSettingValue('config',{
    currency:'NAD',
    paymentMode:'deposit',
    defaultDepositValue:30,
    taxRate:0,
    serviceFee:0
  })
  // Carry the pax split so repricing a split-priced booking (after a discount change) keeps the
  // adult/child total instead of collapsing to base_price × quantity.
  const pricingPayload={ quantity:Number(booking.quantity || 1), adult_quantity:Number(booking.adult_quantity || 0), child_quantity:Number(booking.child_quantity || 0) }
  const basePricing=calculatePricing(service,pricingPayload,settings as Json)
  const discountAmount=await syncStoredBookingDiscountAmounts(bookingId,basePricing.totalAmount)
  const pricing=calculatePricing(service,pricingPayload,settings as Json,discountAmount)
  const outstandingAmounts=resolveOutstandingAmounts(pricing,normalizeText(booking.payment_status) || 'pending')
  const { error }=await adminClient.from('bookings').update({
    subtotal_amount:pricing.subtotalAmount,
    addons_amount:0-pricing.discountAmount,
    tax_amount:pricing.taxAmount,
    service_fee_amount:pricing.serviceFeeAmount,
    total_amount:pricing.totalAmount,
    amount_due_now:outstandingAmounts.amountDueNow,
    amount_due_later:outstandingAmounts.amountDueLater,
    updated_by:userId
  }).eq('id',bookingId)
  if(error)throw error
  await syncBookingItems(bookingId,service,pricing)
  await syncBookingOperatorAssignmentAmount(bookingId,Number(pricing.totalAmount || 0))
  await syncInvoiceForBooking(bookingId)
  await maybeCreateAutomatedOfficeSettlement(bookingId,userId)
  await syncReconciliationRecordForBooking(bookingId,userId)
  return pricing
}

const upsertManualBookingDiscount=async(bookingId:string,payload:Json,userId:string)=>{
  const booking=await safeMaybeSingle<Json>(
    adminClient
      .from('bookings')
      .select('id,status,total_amount,brand_code')
      .eq('id',bookingId)
      .maybeSingle()
  )
  if(!booking)throw new Error('Booking not found.')
  const consultantComment=normalizeText(payload.consultant_comment || payload.comment)
  if(!consultantComment)throw new Error('A consultant comment is required for booking discounts.')
  const clearDiscount=payload.clear===true || normalizeText(payload.action)==='clear'
  const deleteExisting=await adminClient.from('booking_discounts').delete().eq('booking_id',bookingId).eq('source_type','manual')
  if(deleteExisting.error && !['42P01','PGRST205'].includes(String(deleteExisting.error.code || '')))throw deleteExisting.error
  let discount:Json | null=null
  if(!clearDiscount){
    const discountType=normalizeText(payload.discount_type) || 'percentage'
    if(!['percentage','fixed'].includes(discountType))throw new Error('Discount type must be percentage or fixed.')
    const discountValue=Number(payload.discount_value || 0)
    if(discountValue<=0)throw new Error('Discount value must be greater than zero.')
    const amount=normalizeDiscountAmount(Number(booking.total_amount || 0),discountType,discountValue)
    const insert=await safeMaybeSingle<Json>(
      adminClient
        .from('booking_discounts')
        .insert({
          booking_id:bookingId,
          source_type:'manual',
          source_id:null,
          code:'MANUAL',
          description:normalizeText(payload.description) || 'Consultant booking discount',
          amount,
          discount_type:discountType,
          discount_value:discountValue,
          consultant_comment:consultantComment,
          created_by:safeUuid(userId)
        })
        .select()
        .single()
    )
    discount=insert
  }
  const pricing=await repriceBookingFromStoredDiscounts(bookingId,userId)
  await insertStatusHistory(
    bookingId,
    String(booking.status || ''),
    String(booking.status || ''),
    clearDiscount ? 'Manual booking discount cleared' : `Manual booking discount applied: ${consultantComment}`,
    `admin:${userId}`,
    userId
  )
  await createAdminNote({
    booking_id:bookingId,
    note:clearDiscount ? `Manual booking discount cleared: ${consultantComment}` : `Manual booking discount applied: ${consultantComment}`,
    is_private:true
  },userId)
  return { success:true, discount, pricing }
}

const createOfficeInvoice=async(payload:Json,userId:string)=>{
  const bookingId=normalizeText(payload.booking_id)
  const invoiceType=normalizeText(payload.invoice_type) || 'operator_commission'
  const payeeType=normalizeText(payload.payee_type) || 'operator'
  const booking=bookingId
    ? await safeMaybeSingle<Json>(adminClient.from('bookings').select('id,reference,brand_code,total_amount,currency_code,service_id').eq('id',bookingId).maybeSingle())
    : null
  const operator=normalizeText(payload.operator_id)
    ? await safeMaybeSingle<Json>(adminClient.from('operators').select('*').eq('id',normalizeText(payload.operator_id)).maybeSingle())
    : null
  const agent=normalizeText(payload.agent_id)
    ? await safeMaybeSingle<Json>(adminClient.from('agents').select('*').eq('id',normalizeText(payload.agent_id)).maybeSingle())
    : null
  const commissionBase=Number(payload.commission_base_amount || booking?.total_amount || 0)
  let commissionAmount=Number(payload.commission_amount || 0)
  if(!commissionAmount && operator){
    commissionAmount=normalizeDiscountAmount(commissionBase,String(operator.commission_type || 'percentage'),Number(operator.commission_value || 0))
  }
  if(!commissionAmount && agent){
    commissionAmount=normalizeDiscountAmount(commissionBase,String(agent.commission_type || 'percentage'),Number(agent.commission_value || 0))
  }
  const subtotalAmount=Object.prototype.hasOwnProperty.call(payload,'subtotal_amount')
    ? Number(payload.subtotal_amount || 0)
    : (['agent','operator'].includes(payeeType) ? 0 : commissionBase || 0)
  const taxAmount=Number(payload.tax_amount || 0)
  const totalAmount=Number((subtotalAmount + commissionAmount + taxAmount).toFixed(2))
  const officeBrandCode=normalizeText(booking?.brand_code || payload.brand_code) || 'true-travel'
  const brandProfile=await getBrandByCode(officeBrandCode)
  const invoicePrefix=normalizeInvoicePrefix(brandProfile.invoice_prefix || brandProfile.booking_prefix || 'SB','SB')
  const invoiceNumber=normalizeText(payload.invoice_number) || await reserveInvoiceNumber('office_invoice',officeBrandCode,invoicePrefix,bookingId)
  const { data:invoice,error }=await adminClient.from('office_invoices').insert({
    booking_id:bookingId || null,
    invoice_number:invoiceNumber,
    invoice_type:invoiceType,
    payee_type:payeeType,
    agent_id:agent?.id || null,
    operator_id:operator?.id || null,
    status:normalizeText(payload.status) || 'issued',
    currency_code:String(payload.currency_code || booking?.currency_code || 'NAD'),
    subtotal_amount:subtotalAmount,
    commission_amount:commissionAmount,
    tax_amount:taxAmount,
    total_amount:totalAmount,
    issued_at:nowIso(),
    due_at:payload.due_at || null,
    notes:normalizeText(payload.notes),
    metadata:{ actor_user_id:safeUuid(userId), source:'booking-api' }
  }).select().single()
  if(error)throw error
  const itemDescription=normalizeText(payload.line_description) || (
    payeeType==='agent'
      ? 'Agent commission payable'
      : payeeType==='operator'
        ? 'Operator / supplier payable'
        : 'Internal settlement'
  )
  const itemInsert=await adminClient.from('office_invoice_items').insert({
    office_invoice_id:invoice.id,
    description:itemDescription,
    quantity:1,
    unit_price:totalAmount,
    line_total:totalAmount,
    metadata:{ booking_reference:booking?.reference || '' }
  })
  if(itemInsert.error && !['42P01','PGRST205'].includes(String(itemInsert.error.code || '')))throw itemInsert.error
  if(bookingId && operator)await maybeLinkBookingOperator(bookingId,operator,commissionAmount)
  if(bookingId && agent)await maybeLinkBookingAgent(bookingId,agent,commissionAmount)
  if(bookingId)await syncReconciliationRecordForBooking(bookingId,userId)
  return { success:true, office_invoice:invoice }
}

const maybeCreateAutomatedOfficeSettlement=async(bookingId:string,userId:string | null='')=>{
  const booking=await safeMaybeSingle<Json>(
    adminClient
      .from('bookings')
      .select('id,reference,status,total_amount,currency_code,metadata')
      .eq('id',bookingId)
      .maybeSingle()
  )
  if(!booking)return null
  if(normalizeText(booking.status)!=='finalised')return null
  const commercials=normalizeJsonRecord((booking.metadata as Json)?.commercials)
  const sellingModel=normalizeText(commercials.selling_model)
  const operatorAssignment=await safeMaybeSingle<Json>(adminClient.from('booking_operators').select('*').eq('booking_id',bookingId).maybeSingle())
  const agentAssignment=await safeMaybeSingle<Json>(adminClient.from('booking_agents').select('*').eq('booking_id',bookingId).maybeSingle())
  let latestInvoice:Json | null=null
  if(operatorAssignment?.operator_id && Number(operatorAssignment.commission_amount || 0)>0){
    const existingOperatorInvoice=await safeMaybeSingle<Json>(
      adminClient
        .from('office_invoices')
        .select('id,status')
        .eq('booking_id',bookingId)
        .in('invoice_type',['supplier_payable','operator_commission'])
        .neq('status','cancelled')
        .maybeSingle()
    )
    if(existingOperatorInvoice?.id){
      const nextAmount=Number(operatorAssignment.commission_amount || 0)
      if(['draft','issued','approved'].includes(normalizeText(existingOperatorInvoice.status) || 'issued')){
        const updateInvoice=await adminClient.from('office_invoices').update({
          commission_amount:nextAmount,
          total_amount:nextAmount,
          updated_at:nowIso()
        }).eq('id',String(existingOperatorInvoice.id))
        if(updateInvoice.error && !['42P01','PGRST205'].includes(String(updateInvoice.error.code || '')))throw updateInvoice.error
        const deleteItems=await adminClient.from('office_invoice_items').delete().eq('office_invoice_id',String(existingOperatorInvoice.id))
        if(deleteItems.error && !['42P01','PGRST205'].includes(String(deleteItems.error.code || '')))throw deleteItems.error
        const insertItem=await adminClient.from('office_invoice_items').insert({
          office_invoice_id:String(existingOperatorInvoice.id),
          description:'Operator / supplier payable',
          quantity:1,
          unit_price:nextAmount,
          line_total:nextAmount,
          metadata:{ booking_reference:booking.reference || '' }
        })
        if(insertItem.error && !['42P01','PGRST205'].includes(String(insertItem.error.code || '')))throw insertItem.error
      }
      latestInvoice=existingOperatorInvoice
    }else{
      const result=await createOfficeInvoice({
        booking_id:bookingId,
        operator_id:operatorAssignment.operator_id,
        invoice_type:'supplier_payable',
        payee_type:'operator',
        subtotal_amount:0,
        commission_base_amount:Number(booking.total_amount || 0),
        commission_amount:Number(operatorAssignment.commission_amount || 0),
        currency_code:String(booking.currency_code || 'NAD'),
        notes:'Auto-generated operating partner payable from booking confirmation/completion.'
      },String(userId || ''))
      latestInvoice=result.office_invoice || latestInvoice
    }
  }
  if(agentAssignment?.agent_id && sellingModel==='gross_commission' && Number(agentAssignment.commission_amount || 0)>0){
    const existingAgentInvoice=await safeMaybeSingle<Json>(
      adminClient
        .from('office_invoices')
        .select('id')
        .eq('booking_id',bookingId)
        .eq('invoice_type','agent_commission')
        .neq('status','cancelled')
        .maybeSingle()
    )
    if(!existingAgentInvoice?.id){
      const result=await createOfficeInvoice({
        booking_id:bookingId,
        agent_id:agentAssignment.agent_id,
        invoice_type:'agent_commission',
        payee_type:'agent',
        subtotal_amount:0,
        commission_base_amount:Number(booking.total_amount || 0),
        commission_amount:Number(agentAssignment.commission_amount || 0),
        currency_code:String(booking.currency_code || 'NAD'),
        notes:'Auto-generated selling partner commission from booking confirmation/completion.'
      },String(userId || ''))
      latestInvoice=result.office_invoice || latestInvoice
    }
  }
  return latestInvoice
}

const buildReports=({
  bookings,
  payments,
  invoices,
  officeInvoices,
  refunds
}:{ bookings:Json[], payments:Json[], invoices:Json[], officeInvoices:Json[], refunds:Json[] })=>{
  const isCancelledBooking=(booking:Json)=>['cancelled','refunded'].includes(normalizeText(booking.status)) || normalizeText(booking.payment_status)==='cancelled'
  const liveBookings=bookings.filter(booking=>!isCancelledBooking(booking))
  const liveBookingIds=new Set(liveBookings.map(booking=>String(booking.id || '')))
  const livePayments=payments.filter(payment=>liveBookingIds.has(String(payment.booking_id || '')))
  const liveInvoices=invoices.filter(invoice=>liveBookingIds.has(String(invoice.booking_id || '')))
  const liveOfficeInvoices=officeInvoices.filter(invoice=>!invoice.booking_id || liveBookingIds.has(String(invoice.booking_id || '')))
  const liveRefunds=refunds.filter(refund=>!refund.booking_id || liveBookingIds.has(String(refund.booking_id || '')))
  const grossRevenue=liveBookings.reduce((sum,booking)=>sum+Number(booking.total_amount || 0),0)
  const paidRevenue=livePayments
    .filter(payment=>['paid','partially_paid'].includes(String(payment.status || '')))
    .reduce((sum,payment)=>sum+Number(payment.amount_received || payment.amount || 0),0)
  const refundExposure=liveRefunds.reduce((sum,refund)=>sum+Number(refund.amount || 0),0)
  const guestOutstanding=liveInvoices
    .filter(invoice=>!['paid','cancelled','refunded'].includes(String(invoice.status || '')))
    .reduce((sum,invoice)=>sum+Number(invoice.balance_amount || 0),0)
  const officePayables=liveOfficeInvoices
    .filter(invoice=>!['paid','cancelled'].includes(String(invoice.status || '')))
    .reduce((sum,invoice)=>sum+Number(invoice.total_amount || 0),0)
  const statusBreakdown=['provisional','finalised','cancelled','refunded'].map(status=>({
    status,
    count:bookings.filter(booking=>String(booking.status || '')===status).length
  }))
  return {
    overview:{
      total_bookings:liveBookings.length,
      cancelled_bookings:bookings.length-liveBookings.length,
      gross_revenue:Number(grossRevenue.toFixed(2)),
      paid_revenue:Number(paidRevenue.toFixed(2)),
      guest_outstanding:Number(guestOutstanding.toFixed(2)),
      office_payables:Number(officePayables.toFixed(2)),
      refund_exposure:Number(refundExposure.toFixed(2))
    },
    status_breakdown:statusBreakdown,
    recent_guest_invoices:liveInvoices.slice(0,8),
    recent_office_invoices:liveOfficeInvoices.slice(0,8),
    recent_refunds:liveRefunds.slice(0,8)
  }
}

const sendNewBookingPush=async(info:{guestName:string, brandLabel:string, serviceName:string, bookingId:string})=>{
  // Best-effort push for new GUEST bookings. Never throws — a push failure must not
  // affect the booking. No-ops until the OneSignal secrets are configured.
  try{
    const appId=normalizeText(Deno.env.get('ONESIGNAL_APP_ID'))
    const restKey=normalizeText(Deno.env.get('ONESIGNAL_REST_API_KEY'))
    if(!appId||!restKey)return // feature dark until configured
    const launchUrl=`https://skybook-8rd.pages.dev/booking-admin.html?tab=bookings&booking=${encodeURIComponent(info.bookingId)}&view=booking`
    const body={
      app_id:appId,
      // This OneSignal app's default broadcast segment is "Total Subscriptions"
      // (newer naming). The legacy "Subscribed Users" segment is empty here and
      // returns "All included players are not subscribed".
      included_segments:['Total Subscriptions'],
      headings:{ en:`New ${info.brandLabel} booking` },
      contents:{ en:`${info.guestName}${info.serviceName?` · ${info.serviceName}`:''}` },
      // Sent as custom data (not top-level `url`) so the Android app opens the
      // booking inside its own WebView instead of the system browser.
      data:{ open_url:launchUrl },
      // web_url is WEB-ONLY: makes a tap on the iPad PWA / desktop browser open
      // the booking. The native Android app ignores it (it uses data.open_url).
      web_url:launchUrl
    }
    // Newer OneSignal keys (os_v2_...) use "Key", legacy keys use "Basic".
    const authHeader=restKey.startsWith('os_v2_') ? `Key ${restKey}` : `Basic ${restKey}`
    const res=await fetch('https://api.onesignal.com/notifications',{
      method:'POST',
      headers:{ 'Content-Type':'application/json', 'Authorization':authHeader },
      body:JSON.stringify(body)
    })
    if(!res.ok){
      const txt=await res.text().catch(()=> '')
      console.error('OneSignal push failed',res.status,txt)
    }
  }catch(err){
    console.error('OneSignal push error',err instanceof Error ? err.message : String(err))
  }
}

// A manual price typed on the booking form. Blank means "price from the pax". A typed 0 is a real
// price and arrives with price_override_set:true — older consoles send 0 for a blank field, so a bare
// 0 is never taken as an override.
const readPriceOverride=(source:Json)=>{
  const raw=source.price_override
  if(raw===null||raw===undefined||normalizeText(raw)==='')return null
  const amount=Number(raw)
  if(!Number.isFinite(amount)||amount<0)return null
  if(amount>0)return amount
  return source.price_override_set===true ? 0 : null
}
// The request's override when it sends one; otherwise the booking's own, so an action that does not
// resend the price (approve, cancel, reinstate, confirm) keeps a custom price instead of repricing.
const resolvePriceOverride=(payload:Json,requestMetadata:Json,existingMetadata:Json={})=>{
  const has=(source:Json)=>Object.prototype.hasOwnProperty.call(source,'price_override')
  if(has(payload))return readPriceOverride(payload)
  if(has(requestMetadata))return readPriceOverride(requestMetadata)
  return readPriceOverride(existingMetadata)
}

const createBooking=async(payload:Json,{isAdmin=false,userId='',brandCode=DEFAULT_BOOKING_BRAND}={})=>{
  const settings=await getSettingValue('config',{
    currency:'NAD',
    paymentMode:'deposit',
    defaultDepositValue:30,
    taxRate:0,
    serviceFee:0
  })
  // The site the request came from, and the brand that handles the booking. They differ only for a
  // retired brand: a True Travel website booking is booked as Iventure. The tour must still be one
  // that site shows, so a website booking looks its tour up under the site's own brand.
  const siteBrandCode=normalizeText(brandCode) || DEFAULT_BOOKING_BRAND
  const bookingBrandCode=successorBrand(siteBrandCode)
  const fromRetiredSite=!isAdmin && isRetiredBrand(siteBrandCode)
  const siteBrandName=BRAND_EMAIL_NAMES[siteBrandCode as keyof typeof BRAND_EMAIL_NAMES] || siteBrandCode
  const brand=await getBrandByCode(bookingBrandCode)
  const bookingBrand=String(brand.code || bookingBrandCode)
  const formBrandCode=isAdmin ? bookingBrand : siteBrandCode
  const service=await getServiceBySlug(normalizeText(payload.service_slug),true,formBrandCode)
  validatePublicBookingPayload(service,{...payload,admin_created:isAdmin})
  const basePricing=calculatePricing(service,payload,settings as Json)
  const promotionState=await applyPromotions(service as unknown as Json,payload,basePricing)
  let bookingPersisted=false
  try{
  const pricing=calculatePricing(service,payload,settings as Json,promotionState.totalDiscountAmount)
  const requestMetadata=(payload.metadata && typeof payload.metadata==='object' && !Array.isArray(payload.metadata) ? payload.metadata : {}) as Json
  await validateCustomBookingFields(formBrandCode,requestMetadata,true)
  const requestSource=normalizeText(payload.source) || normalizeText(requestMetadata.source)
  // A retired brand's site names itself in its source ("true_travel_public_booking"); the booking is
  // simply a website booking now, and metadata.site_brand records which website.
  const bookingSource=(fromRetiredSite ? '' : requestSource) || (isAdmin ? 'admin' : 'website')
  const customerSnapshot=buildBookingCustomerSnapshot(payload.customer as Json||{})
  const customer=await upsertCustomer(payload.customer as Json||{},{
    brandCode:bookingBrand,
    bookingSource,
    sourcePage:normalizeText(payload.source_page) || normalizeText(requestMetadata.source_page),
    createdVia:normalizeText(payload.created_via) || normalizeText(requestMetadata.created_via) || (isAdmin ? 'skybook_admin' : 'website'),
    notes:normalizeText(((payload.customer as Json)||{}).notes) || normalizeText(payload.notes)
  })
  const requestedReference=normalizeBookingReference(payload.reference)
  const bookingPrefix=String(brand.booking_prefix || 'TT')
  if(requestedReference && await bookingReferenceExists(requestedReference)){
    throw new Error('Booking reference already exists. Please use a unique reference.')
  }
  let reference=requestedReference || await createUniqueBookingReference(bookingPrefix)
  const desiredStatus=normalizeText(payload.status)
  const desiredPaymentStatus=normalizeText(payload.payment_status)
  const selectedPaymentProvider=normalizeText(payload.payment_provider || payload.provider) || 'manual_eft'
  const priceOverrideCreate=resolvePriceOverride(payload,requestMetadata)
  // FOC and Invoice carry no rate, whatever the pax price or an override says.
  const rateCreate=isZeroRatePaymentProcess(desiredPaymentStatus) ? 0 : priceOverrideCreate
  const finalPricingCreate=rateCreate!==null
    ? {...pricing,totalAmount:rateCreate,subtotalAmount:rateCreate,amountDueNow:rateCreate,amountDueLater:0,taxAmount:0,serviceFeeAmount:0,discountAmount:0}
    : pricing
  const bookingStatus=(['provisional','finalised','cancelled'].includes(desiredStatus) ? desiredStatus : null) || (isAdmin ? 'finalised' : 'provisional')
  // Payment Process: payment_status now directly holds the settlement method (cash/card/eft/voucher/foc)
  // or blank if not yet recorded. New bookings — admin or website — always start unpaid unless the
  // caller explicitly supplied a method.
  const paymentStatus=desiredPaymentStatus || ''
  const outstandingAmounts=resolveOutstandingAmounts(finalPricingCreate,paymentStatus)
  // Split payments entered on the booking form are checked against the real total before the booking
  // is written, so a booking is never saved with only some of its payments.
  const splitRowsCreate=isAdmin ? normalizeSplitPayments(payload.split_payments) : []
  if(splitRowsCreate.length){
    if(isSettledPaymentProcess(paymentStatus))throw new Error('Use either a Payment Process or split payments, not both.')
    validateBookingPayments(splitRowsCreate,Number(finalPricingCreate.totalAmount || 0),{mode:'settle',allowOverpayment:payload.allow_overpayment===true})
  }
  const buildBookingInsert=(nextReference:string)=>({
    reference:nextReference,
    brand_code:bookingBrand,
    customer_id:customer.id,
    service_id:service.id,
    status:bookingStatus,
    payment_status:paymentStatus,
    source:bookingSource,
    preferred_date:normalizeText(payload.preferred_date) || null,
    confirmed_date:bookingStatus==='finalised' ? (normalizeText(payload.preferred_date)||null) : null,
    quantity:finalPricingCreate.quantity,
    adult_quantity:Number(payload.adult_quantity||0),
    child_quantity:Number(payload.child_quantity||0),
    infant_quantity:Number(payload.infant_quantity||requestMetadata.infant_quantity||0),
    currency_code:service.currency,
    subtotal_amount:finalPricingCreate.subtotalAmount,
    addons_amount:0-finalPricingCreate.discountAmount,
    tax_amount:finalPricingCreate.taxAmount,
    service_fee_amount:finalPricingCreate.serviceFeeAmount,
    total_amount:finalPricingCreate.totalAmount,
    amount_due_now:outstandingAmounts.amountDueNow,
    amount_due_later:outstandingAmounts.amountDueLater,
    customer_notes:normalizeText(payload.notes),
    lookup_email:customer.email,
    metadata:{
      ...requestMetadata,
      ...(normalizeText(payload.guide_name) ? {guide_name:normalizeText(payload.guide_name)} : {}),
      source:bookingSource,
      brand_code:bookingBrand,
      // The website a guest booked on. Staff see it on the booking, Site Analytics counts a booking
      // only for the site it was made on, and a retired brand's guests get a welcome note.
      ...(isAdmin ? {} : {site_brand:siteBrandCode}),
      source_page:normalizeText(payload.source_page) || normalizeText(requestMetadata.source_page),
      created_via:normalizeText(payload.created_via) || normalizeText(requestMetadata.created_via) || (isAdmin ? 'skybook_admin' : 'website'),
      // Where the booking was made, set from the route that received it, never from the request, and
      // kept on every later edit — so a website booking still reads as one after staff change it.
      origin:isAdmin ? 'skybook' : 'website',
      customer_snapshot:customerSnapshot,
      price_override:priceOverrideCreate ?? 0,
      price_override_set:priceOverrideCreate!==null
    }
  })

  let booking:Json | null=null
  let lastInsertError:unknown=null
  for(let attempt=0;attempt<6;attempt+=1){
    const { data,error }=await adminClient.from('bookings').insert(buildBookingInsert(reference)).select().single()
    if(!error){
      booking=data
      break
    }
    lastInsertError=error
    if(isUniqueViolation(error)&&!requestedReference){
      reference=await createUniqueBookingReference(bookingPrefix)
      continue
    }
    if(isUniqueViolation(error)&&requestedReference){
      throw new Error('Booking reference already exists. Please use a unique reference.')
    }
    throw new Error((error as {message?:string})?.message || 'Booking insert failed.')
  }
  if(!booking)throw new Error(((lastInsertError as {message?:string})?.message) || 'Unable to create booking with a unique reference.')
  const bookingId=String(booking.id || '')
  if(!bookingId)throw new Error('Booking was created without an id.')
  bookingPersisted=true

  await syncBookingItems(bookingId,service,pricing)
  // A Payment Process chosen on the booking form settles the whole total (FOC settles nothing).
  await createOrUpdatePayment(
    bookingId,
    paymentStatus,
    isSettledPaymentProcess(paymentStatus) ? (isZeroRatePaymentProcess(paymentStatus) ? 0 : Number(finalPricingCreate.totalAmount || 0)) : outstandingAmounts.amountDueNow,
    service.currency,
    selectedPaymentProvider
  )
  await maybeCreateBookingDiscounts(bookingId,promotionState.discounts)
  if(splitRowsCreate.length){
    await recordBookingPayments(bookingId,splitRowsCreate,userId,{mode:'settle',allowOverpayment:payload.allow_overpayment===true,source:'booking_form_split_payment'})
  }
  if(promotionState.couponReserved){
    const auditInsert=await adminClient.from('coupon_redemptions').insert({
      coupon_id:promotionState.couponReserved.id,
      booking_id:bookingId,
      brand_code:siteBrandCode,
      amount:promotionState.couponReserved.amount
    })
    if(auditInsert.error && !String(auditInsert.error.code||'').includes('23505')){
      console.error('coupon_redemptions insert failed',auditInsert.error.message)
    }
  }
  const voucherDiscount=promotionState.discounts.find(item=>item.source_type==='voucher')?.amount || 0
  const agentDiscount=promotionState.discounts.find(item=>item.source_type==='agent')?.amount || 0
  await maybeApplyVoucherRedemption(bookingId,promotionState.voucherRow,voucherDiscount)
  await maybeLinkBookingAgent(bookingId,promotionState.agentRow,agentDiscount)
  await maybeAllocateResources(bookingId,String(service.id || ''),normalizeText(payload.preferred_date),pricing.quantity)
  await insertStatusHistory(bookingId,null,bookingStatus,isAdmin ? 'Booking created in admin' : `Booking created via ${bookingSource}`,isAdmin ? 'admin' : bookingSource,userId||null)
  await syncInvoiceForBooking(bookingId)
  await syncLifecycleTasks(bookingId,userId || null)
  await maybeCreateAutomatedOfficeSettlement(bookingId,userId || null)
  await syncReconciliationRecordForBooking(bookingId,userId || null)
  // Automatic emails are for bookings that arrive unattended from a brand
  // site. A booking captured in the SkyBook admin is already in front of a
  // consultant, so neither the guest acknowledgement nor the ops alert is sent
  // — the same rule the new-booking push already follows.
  if(!isAdmin){
    await enqueueBookingEmailJob({
      bookingId,
      customerId:customer.id,
      templateKey:'booking_received',
      priority:'high',
      createdBy:userId || null
    })
    await enqueueBookingEmailJob({
      bookingId,
      customerId:customer.id,
      templateKey:'consultant_alert',
      priority:'high',
      createdBy:userId || null
    })
  }
  const consultantWhatsApp=normalizeText(brand.support_whatsapp) || '+264813224270'
  const waMeta=normalizeJsonRecord(requestMetadata)
  const waOpDetails=normalizeJsonRecord(waMeta.operational_details??waMeta)
  const waAdults=Number(payload.adult_quantity||0)
  const waChildren=Number(payload.child_quantity||0)
  const waPaxLabel=waAdults+waChildren>0 ? `${waAdults+waChildren} (${waAdults} adult${waAdults!==1?'s':''}, ${waChildren} child${waChildren!==1?'ren':''})` : String(pricing.quantity||1)
  const waLines=[
    `New ${normalizeText(brand.name)||'Iventure'} booking${fromRetiredSite ? ` (booked on the ${siteBrandName} website)` : ''}!`,
    '',
    `Customer: ${normalizeText(customer.full_name)||'Guest'}`,
    `Phone: ${normalizeText(customer.phone)||'Not provided'}`,
    normalizeText(customer.email) ? `Email: ${normalizeText(customer.email)}` : '',
    `Tour: ${normalizeText(service.name)||'Service'}`,
    `Date: ${normalizeText(payload.preferred_date)||'TBC'}`,
    `Guests: ${waPaxLabel}`,
    (()=>{const mode=normalizeText(String(waOpDetails.pickup_mode||waMeta.pickup_mode||''));return mode ? `Transport: ${mode==='self_drive'?'Self Drive':mode==='transfer'?'Transfer':mode}` : ''})(),
    normalizeText(String(waOpDetails.departure_time||waOpDetails.departure_window||waMeta.departure_label||'')) ? `Departure: ${normalizeText(String(waOpDetails.departure_time||waOpDetails.departure_window||waMeta.departure_label||''))}` : '',
    normalizeText(String(waOpDetails.nationality||waMeta.nationality||'')) ? `Nationality: ${normalizeText(String(waOpDetails.nationality||waMeta.nationality||''))}` : '',
    normalizeText(String(waOpDetails.dietary_requirements||waMeta.dietary_requirements||'')) ? `Dietary: ${normalizeText(String(waOpDetails.dietary_requirements||waMeta.dietary_requirements||''))}` : '',
    normalizeText(String(waMeta.booked_by||waOpDetails.booked_by||'')) ? `Booked by: ${normalizeText(String(waMeta.booked_by||waOpDetails.booked_by||''))}` : '',
    normalizeText(String(waMeta.guide_name||payload.guide_name||'')) ? `Guide(s): ${normalizeText(String(waMeta.guide_name||payload.guide_name||''))}` : '',
    normalizeText(String(waMeta.skipper_name||'')) ? `Skipper(s): ${normalizeText(String(waMeta.skipper_name||''))}` : '',
    normalizeText(payload.notes) ? `Notes: ${normalizeText(payload.notes)}` : '',
    '',
    `Total: ${normalizeText(service.currency)||'NAD'} ${Number(pricing.totalAmount||0).toFixed(2)}`,
    `Ref: ${reference}`
  ].filter(line=>line!==undefined&&line!=='')
  const waBody=waLines.join('\n')
  void sendWhatsAppMessage(consultantWhatsApp,waBody).catch(err=>console.error('WhatsApp alert failed:',err?.message))
  await processDueSystemJobs()

  if(!isAdmin){
    await sendNewBookingPush({
      guestName:normalizeText(customer.full_name) || 'Guest',
      brandLabel:`${String((brand as Json)?.name || bookingBrand)}${fromRetiredSite ? ` (${siteBrandName} site)` : ''}`,
      serviceName:String((service as Json)?.name || ''),
      bookingId
    })
  }

  return {
    id:bookingId,
    reference,
    brand_code:bookingBrand,
    site_brand:siteBrandCode,
    status:bookingStatus,
    payment_status:paymentStatus,
    total_amount:pricing.totalAmount,
    currency:service.currency,
    discount_applied:Boolean(promotionState.couponReserved)
  }
  }catch(err){
    if(!bookingPersisted && promotionState?.couponReserved){
      await adminClient.rpc('release_coupon',{p_coupon_id:promotionState.couponReserved.id})
    }
    throw err
  }
}

const updateBooking=async(id:string,payload:Json,userId:string)=>{
  const { data:existing,error:existingError }=await adminClient.from('bookings').select('*').eq('id',id).single()
  if(existingError||!existing)throw new Error('Booking not found.')
  const { data:existingPayment }=await adminClient.from('payments').select('*').eq('booking_id',id).maybeSingle()
  const settings=await getSettingValue('config',{
    currency:'NAD',
    paymentMode:'deposit',
    defaultDepositValue:30,
    taxRate:0,
    serviceFee:0
  })
  const currentCustomer=await adminClient.from('customers').select('*').eq('id',existing.customer_id).single()
  const incomingCustomer=(payload.customer as Json)||{}
  const requestMetadata=(payload.metadata && typeof payload.metadata==='object' && !Array.isArray(payload.metadata) ? payload.metadata : {}) as Json
  // An old booking keeps a retired brand as history, but no booking can be moved onto one.
  const requestedBrandCode=normalizeText(payload.brand_code)||normalizeText(existing.brand_code)
  const nextBrandCode=requestedBrandCode===normalizeText(existing.brand_code) ? requestedBrandCode : successorBrand(requestedBrandCode)
  await validateCustomBookingFields(nextBrandCode,requestMetadata,Object.prototype.hasOwnProperty.call(requestMetadata,'custom_fields'))
  const nextSource=(Object.prototype.hasOwnProperty.call(payload,'source') ? normalizeText(payload.source) : '') || normalizeText(requestMetadata.source) || normalizeText(existing.source) || 'admin'
  const nextCustomerPayload={
    full_name:normalizeText(incomingCustomer.full_name ?? payload.customer_name ?? currentCustomer.data?.full_name),
    // The console shows no address for a guest without one; a blank keeps the booking's own customer.
    email:normalizeText(incomingCustomer.email ?? payload.customer_email ?? currentCustomer.data?.email)
      || (isPlaceholderEmail(currentCustomer.data?.email) ? normalizeText(currentCustomer.data?.email) : ''),
    phone:normalizeText(incomingCustomer.phone ?? payload.customer_phone ?? currentCustomer.data?.phone),
    whatsapp:normalizeText(incomingCustomer.whatsapp ?? payload.customer_phone ?? currentCustomer.data?.whatsapp)
  }
  const customerSnapshot=buildBookingCustomerSnapshot(nextCustomerPayload)
  const customer=await upsertCustomer(nextCustomerPayload,{
    brandCode:nextBrandCode,
    bookingSource:nextSource,
    sourcePage:normalizeText(payload.source_page) || normalizeText(requestMetadata.source_page) || normalizeText(existing.metadata?.source_page),
    createdVia:normalizeText(payload.created_via) || normalizeText(requestMetadata.created_via) || normalizeText(existing.metadata?.created_via) || 'skybook_admin',
    notes:normalizeText(incomingCustomer.notes) || normalizeText(payload.notes) || normalizeText(existing.customer_notes),
    preserveExistingIdentity:true
  })
  let serviceId=existing.service_id
  let serviceSlug=''
  let service=(
    await fetchServices({
      includeInactive:true,
      brandCode:nextBrandCode
    })
  ).find(item=>String(item.id)===String(serviceId))
  if(normalizeText(payload.service_slug)){
    service=await getServiceBySlug(normalizeText(payload.service_slug),true,nextBrandCode)
    serviceId=service.id
    serviceSlug=service.slug
  }
  if(!service)throw new Error('Service not found.')
  const nextStatus=normalizeText(payload.status)||existing.status
  let nextPaymentStatus=normalizeText(payload.payment_status)||existing.payment_status
  const workflowAction=normalizeText(payload.workflow_action || payload.workflow || payload.system_action)
  const statusChangeRequested=Object.prototype.hasOwnProperty.call(payload,'status')&&nextStatus!==normalizeText(existing.status)
  const paymentStatusChangeRequested=Object.prototype.hasOwnProperty.call(payload,'payment_status')&&nextPaymentStatus!==normalizeText(existing.payment_status)
  const isSystemActor=!normalizeText(userId) || workflowAction==='system_automation'
  // isNoShowWorkflow now targets 'cancelled' (no-show folds into cancellation, same reason requirement).
  const isCancellationWorkflow=workflowAction==='cancel_booking'&&nextStatus==='cancelled'&&Boolean(normalizeText(payload.reason))
  const isNoShowWorkflow=workflowAction==='no_show'&&nextStatus==='cancelled'&&Boolean(normalizeText(payload.reason))
  // Reschedule no longer changes status at all (see rescheduleBooking) — no flag needed for it here;
  // a reschedule PATCH never includes `status`, so statusChangeRequested is false and this whole
  // authorization block is skipped for that call entirely.
  // isReservationAcceptanceWorkflow now only ever targets 'finalised' (accepting a website booking).
  // Declining one goes through isCancellationWorkflow instead (nextStatus:'cancelled', reason).
  const isReservationAcceptanceWorkflow=workflowAction==='accept_reservation'
    && ['provisional'].includes(normalizeText(existing.status))
    && nextStatus==='finalised'
  // isReinstateWorkflow now serves two callers: reinstating a cancelled booking back to active
  // (finalised), and reinstating a declined reservation back to needing review (provisional).
  const isReinstateWorkflow=workflowAction==='reinstate'
    && normalizeText(existing.status)==='cancelled'
    && ['finalised','provisional'].includes(nextStatus)
    && Boolean(normalizeText(payload.reason))
  const isConfirmBookingWorkflow=workflowAction==='confirm_booking'
    && normalizeText(existing.status)==='provisional'
    && nextStatus==='finalised'
  const isUpdatePaymentStatusWorkflow=workflowAction==='update_payment_status'
    && normalizeText(existing.status)==='finalised'
    && nextStatus===normalizeText(existing.status)
    && ['',...FORM_PAYMENT_PROCESSES].includes(nextPaymentStatus)
  const isAdminEditWorkflow=workflowAction==='admin_edit'
  if((statusChangeRequested||paymentStatusChangeRequested)&&!isSystemActor&&!isAdminEditWorkflow&&!isCancellationWorkflow&&!isNoShowWorkflow&&!isReservationAcceptanceWorkflow&&!isReinstateWorkflow&&!isConfirmBookingWorkflow&&!isUpdatePaymentStatusWorkflow){
    throw new Error('Booking status is controlled by SkyBook workflows. Use payment, cancellation, reservation acceptance, reinstate, or automation actions.')
  }
  const selectedPaymentProvider=normalizeText(payload.payment_provider || payload.provider) || normalizeText(existingPayment?.provider) || 'manual_eft'
  if(!isAdminEditWorkflow)validateBookingTransition(existing.status,nextStatus,nextPaymentStatus)
  if(nextStatus==='cancelled'&&normalizeText(existing.status)!=='cancelled'&&!normalizeText(payload.reason)){
    throw new Error('A cancellation reason is required before cancelling a booking.')
  }
  const nextPreferredDate=Object.prototype.hasOwnProperty.call(payload,'preferred_date')
    ? (normalizeText(payload.preferred_date)||null)
    : existing.preferred_date
  const nextQuantity=Math.max(1,Number(payload.quantity||existing.quantity||1))
  const nextAdultQuantity=Object.prototype.hasOwnProperty.call(payload,'adult_quantity') ? Number(payload.adult_quantity||0) : Number(existing.adult_quantity||0)
  const nextChildQuantity=Object.prototype.hasOwnProperty.call(payload,'child_quantity') ? Number(payload.child_quantity||0) : Number(existing.child_quantity||0)
  // Always carry the pax split into repricing so a partial update (e.g. a status-only PATCH that
  // omits adult/child) reprices from the booking's real adults/children instead of collapsing to
  // base_price × quantity and wiping a correct split-priced total.
  const pricingPayload={...(payload.quantity!==undefined ? payload : {}),quantity:nextQuantity,adult_quantity:nextAdultQuantity,child_quantity:nextChildQuantity}
  const basePricing=calculatePricing(service,pricingPayload,settings as Json)
  const storedDiscountAmount=await syncStoredBookingDiscountAmounts(id,basePricing.totalAmount)
  const pricing=calculatePricing(service,pricingPayload,settings as Json,storedDiscountAmount)
  // price_override is a DELIBERATE admin-typed manual price ("only fill this to override the
  // calculated price"). Honour it whenever set; a booking with no override reprices from pax.
  // (Do NOT treat override==total as "stale" — ~69 prod bookings are intentionally custom-priced
  // and that heuristic would wipe their price on the next edit.)
  const priceOverride=resolvePriceOverride(payload,requestMetadata,normalizeJsonRecord(existing.metadata))
  const finalTotalAmount=priceOverride!==null ? priceOverride : pricing.totalAmount
  const receivedAmount=Number(existingPayment?.amount_received || 0)
  if(receivedAmount>0 && !['cancelled','refunded',...FORM_PAYMENT_PROCESSES].includes(normalizeText(nextPaymentStatus))){
    nextPaymentStatus=receivedAmount+0.01>=Number(finalTotalAmount || 0) ? 'paid' : 'partially_paid'
  }
  const calculatedOutstandingAmounts=priceOverride!==null
    ? resolveOutstandingAmounts({...pricing,totalAmount:priceOverride,subtotalAmount:priceOverride,amountDueNow:priceOverride,amountDueLater:0},nextPaymentStatus)
    : resolveOutstandingAmounts(pricing,nextPaymentStatus)
  const outstandingAmounts=receivedAmount>0 && !['cancelled','refunded','paid',...FORM_PAYMENT_PROCESSES].includes(normalizeText(nextPaymentStatus))
    ? { amountDueNow:Math.max(0,Number((Number(finalTotalAmount || 0)-receivedAmount).toFixed(2))), amountDueLater:0 }
    : calculatedOutstandingAmounts
  // FOC and Invoice carry no rate: the booking total is 0 whatever the pax price or override.
  const isFoc=isZeroRatePaymentProcess(nextPaymentStatus)
  const focTotal=isFoc ? 0 : finalTotalAmount
  const focSubtotal=isFoc ? 0 : (priceOverride!==null ? priceOverride : pricing.subtotalAmount)
  const focTax=isFoc ? 0 : (priceOverride!==null ? 0 : pricing.taxAmount)
  const focServiceFee=isFoc ? 0 : (priceOverride!==null ? 0 : pricing.serviceFeeAmount)
  const focDueNow=isFoc ? 0 : outstandingAmounts.amountDueNow
  const focDueLater=isFoc ? 0 : outstandingAmounts.amountDueLater
  const splitRowsUpdate=normalizeSplitPayments(payload.split_payments)
  if(splitRowsUpdate.length){
    if(isSettledPaymentProcess(nextPaymentStatus) && nextPaymentStatus!==normalizeText(existing.payment_status)){
      throw new Error('Use either a Payment Process or split payments, not both.')
    }
    validateBookingPayments(splitRowsUpdate,Number(focTotal || 0)-receivedAmount,{mode:'settle',allowOverpayment:payload.allow_overpayment===true,isFoc})
  }
  const existingMetadata=normalizeJsonRecord(existing.metadata)
  const cancellationReason=normalizeText(payload.reason)
  const cancellationCategory=normalizeText(payload.cancellation_reason_type || payload.reason_type || requestMetadata.cancellation_reason_type)
  const consultantComment=normalizeText(payload.consultant_comment || payload.cancellation_comment || payload.notes)
  const updatePayload:Json={
    reference:normalizeText(payload.reference)||existing.reference,
    brand_code:nextBrandCode,
    customer_id:customer.id,
    service_id:serviceId,
    status:nextStatus,
    payment_status:nextPaymentStatus,
    source:nextSource,
    preferred_date:nextPreferredDate,
    confirmed_date:nextStatus==='finalised' ? (nextPreferredDate || existing.confirmed_date) : existing.confirmed_date,
    quantity:nextQuantity,
    adult_quantity:Object.prototype.hasOwnProperty.call(payload,'adult_quantity') ? Number(payload.adult_quantity||0) : Number(existing.adult_quantity||0),
    child_quantity:Object.prototype.hasOwnProperty.call(payload,'child_quantity') ? Number(payload.child_quantity||0) : Number(existing.child_quantity||0),
    infant_quantity:Number(payload.infant_quantity||requestMetadata.infant_quantity||existing.infant_quantity||0),
    subtotal_amount:focSubtotal,
    tax_amount:focTax,
    service_fee_amount:focServiceFee,
    total_amount:focTotal,
    amount_due_now:focDueNow,
    amount_due_later:focDueLater,
    currency_code:String(service.currency || existing.currency_code || 'NAD'),
    customer_notes:Object.prototype.hasOwnProperty.call(payload,'notes') ? normalizeText(payload.notes) : existing.customer_notes,
    lookup_email:customer.email,
    cancellation_reason:nextStatus==='cancelled'
      ? cancellationReason
      : (normalizeText(existing.status)==='cancelled'&&nextStatus!=='cancelled' ? null : existing.cancellation_reason),
    metadata:{
      ...existingMetadata,
      ...requestMetadata,
      ...(normalizeText(payload.guide_name) ? {guide_name:normalizeText(payload.guide_name)} : {}),
      source:nextSource,
      brand_code:nextBrandCode,
      source_page:normalizeText(payload.source_page) || normalizeText(requestMetadata.source_page) || normalizeText(existingMetadata.source_page),
      created_via:normalizeText(payload.created_via) || normalizeText(requestMetadata.created_via) || normalizeText(existingMetadata.created_via) || 'skybook_admin',
      origin:normalizeText(existingMetadata.origin) || undefined,
      customer_snapshot:customerSnapshot,
      price_override:priceOverride ?? 0,
      price_override_set:priceOverride!==null,
      ...(nextStatus==='cancelled' ? {
        cancellation:{
          reason_type:cancellationCategory,
          reason:cancellationReason,
          consultant_comment:consultantComment,
          cancelled_at:nowIso(),
          cancelled_by:userId
        }
      } : {}),
      ...(isReinstateWorkflow ? {
        reinstatement:{
          reason:cancellationReason,
          reinstated_at:nowIso(),
          reinstated_by:userId
        },
        cancellation:null
      } : {})
    },
    updated_by:userId
  }
  const { error:updateError }=await adminClient.from('bookings').update(updatePayload).eq('id',id)
  if(updateError)throw updateError
  await createOrUpdatePayment(
    id,
    String(updatePayload.payment_status),
    Number(updatePayload.total_amount ?? finalTotalAmount ?? 0),
    String(updatePayload.currency_code || existing.currency_code || 'NAD'),
    selectedPaymentProvider
  )
  await syncBookingItems(id,service,pricing)
  if(splitRowsUpdate.length){
    await recordBookingPayments(id,splitRowsUpdate,userId,{mode:'settle',allowOverpayment:payload.allow_overpayment===true,source:'booking_form_split_payment'})
  }
  await syncBookingOperatorAssignmentAmount(id,Number(pricing.totalAmount || 0))
  // Build structured field-level diff for amendment tracking
  const amendmentChanges:string[]=[]
  if(updatePayload.preferred_date!==existing.preferred_date)
    amendmentChanges.push(`Date: ${normalizeText(existing.preferred_date)||'Not set'} → ${normalizeText(String(updatePayload.preferred_date||''))||'Not set'}`)
  if(Number(updatePayload.quantity)!==Number(existing.quantity))
    amendmentChanges.push(`Guests: ${existing.quantity} → ${updatePayload.quantity}`)
  if(Number(updatePayload.adult_quantity||0)!==Number(existing.adult_quantity||0))
    amendmentChanges.push(`Adults: ${existing.adult_quantity||0} → ${updatePayload.adult_quantity||0}`)
  if(Number(updatePayload.child_quantity||0)!==Number(existing.child_quantity||0))
    amendmentChanges.push(`Children: ${existing.child_quantity||0} → ${updatePayload.child_quantity||0}`)
  if(String(updatePayload.service_id||'')!==String(existing.service_id||''))
    amendmentChanges.push(`Tour: ${normalizeText(existing.service_name||existing.service_id||'—')} → ${normalizeText(service?.name||String(updatePayload.service_id||'—'))}`)
  if(normalizeText(String(updatePayload.customer_notes||''))!==normalizeText(String(existing.customer_notes||'')))
    amendmentChanges.push(`Notes updated`)
  if(normalizeText(String(updatePayload.source||''))!==normalizeText(String(existing.source||'')))
    amendmentChanges.push(`Source: ${existing.source||'—'} → ${updatePayload.source||'—'}`)
  if(Number(updatePayload.total_amount)!==Number(existing.total_amount))
    amendmentChanges.push(`Total: ${existing.total_amount||0} → ${updatePayload.total_amount||0} ${String(updatePayload.currency_code||existing.currency_code||'NAD')}`)
  // Check metadata field changes (nationality, dietary, guides, etc.)
  const metaFields:Record<string,string>={nationality:'Nationality',booked_by:'Booked by',dietary_requirements:'Dietary',guide_name:'Guide(s)',skipper_name:'Skipper(s)',departure_label:'Departure',pickup_time:'Pickup time'}
  Object.entries(metaFields).forEach(([key,label])=>{
    const oldVal=normalizeText(String(existingMetadata[key]||''))
    const newVal=normalizeText(String(requestMetadata[key]||payload?.metadata?.[key]||''))
    if(newVal&&oldVal!==newVal)amendmentChanges.push(`${label}: ${oldVal||'—'} → ${newVal}`)
  })
  const formatTransportLabel=(mode:string)=>mode==='self_drive' ? 'Self Drive' : mode==='transfer' ? 'Transfer' : ''
  const oldTransport=normalizeText(String(existingMetadata.pickup_mode||''))
  const newTransport=normalizeText(String(requestMetadata.pickup_mode||payload?.metadata?.pickup_mode||''))
  if(newTransport&&oldTransport!==newTransport)
    amendmentChanges.push(`Transport: ${formatTransportLabel(oldTransport)||'—'} → ${formatTransportLabel(newTransport)}`)
  // Reschedule always types a reason in the frontend modal, but a reschedule never changes status
  // (see rescheduleBooking), so the status-change branch below never fires to capture it. Fold it
  // into the amendment diff instead — this also covers a same-date resubmit, which would otherwise
  // leave amendmentChanges empty and silently drop the reason entirely.
  if(workflowAction==='reschedule'){
    const rescheduleReason=normalizeText(payload.reason)
    if(rescheduleReason)amendmentChanges.push(`Reason: ${rescheduleReason}`)
  }
  if(amendmentChanges.length>0){
    const amendmentReason=`Amendment — ${amendmentChanges.join(' | ')}`
    await insertStatusHistory(id,String(updatePayload.status),String(updatePayload.status),amendmentReason,`admin:${userId}`,userId)
  }
  if(updatePayload.status!==existing.status){
    await insertStatusHistory(id,String(existing.status),String(updatePayload.status),normalizeText(payload.reason)||'Booking updated in admin',`admin:${userId}`,userId)
  }
  if(nextStatus==='cancelled'&&cancellationReason){
    await createAdminNote({
      booking_id:id,
      note:[
        cancellationCategory ? `Cancellation reason: ${cancellationCategory}` : 'Cancellation recorded',
        cancellationReason,
        consultantComment ? `Consultant comment: ${consultantComment}` : ''
      ].filter(Boolean).join(' - '),
      is_private:true
    },userId)
  }
  await maybeAllocateResources(id,String(serviceId),normalizeText(String(updatePayload.preferred_date || '')),Number(updatePayload.quantity || existing.quantity || 1))
  await syncInvoiceForBooking(id)
  await syncLifecycleTasks(id,userId)
  await maybeCreateAutomatedOfficeSettlement(id,userId)
  await syncReconciliationRecordForBooking(id,userId)
  if(String(updatePayload.status)==='finalised'){
    await enqueueSystemJob({
      job_type:'operator_settlement_check',
      job_group:'finance',
      priority:'high',
      booking_id:id,
      created_by:userId
    })
  }
  await processDueSystemJobs()
  return {success:true,id,service_slug:serviceSlug}
}

const archiveBooking=async(bookingId:string,payload:Json,userId:string)=>{
  const booking=await safeMaybeSingle<Json>(adminClient.from('bookings').select('*').eq('id',bookingId).maybeSingle())
  if(!booking)throw new Error('Booking not found.')
  const currentStatus=normalizeText(booking.status)
  if(currentStatus!=='provisional'){
    throw new Error('Only reservations may be moved to trash. Cancel bookings with a valid reason instead.')
  }
  const existingMetadata=normalizeJsonRecord(booking.metadata)
  const recordScope='reservation'
  const recordLabel='Reservation'
  const reason=normalizeText(payload.reason)
  if(!reason)throw new Error('A deletion reason is required before deleting a reservation.')
  const archivedAt=nowIso()
  const nextMetadata={
    ...existingMetadata,
    trash:{
      ...normalizeJsonRecord(existingMetadata.trash),
      archived_at:archivedAt,
      reason,
      archived_by:userId,
      scope:recordScope,
      original_status:normalizeText(booking.status) || '',
      original_payment_status:normalizeText(booking.payment_status) || ''
    }
  }
  const { error }=await adminClient.from('bookings').update({
    status:'cancelled',
    payment_status:'',
    cancellation_reason:reason,
    metadata:nextMetadata,
    updated_by:userId
  }).eq('id',bookingId)
  if(error)throw error
  await insertStatusHistory(bookingId,String(booking.status || ''),'cancelled',`${recordLabel} moved to trash: ${reason}`,`admin:${userId}`,userId)
  await createAdminNote({ booking_id:bookingId, note:`${recordLabel} moved to trash: ${reason}`, is_private:true },userId)
  await syncInvoiceForBooking(bookingId)
  return { success:true, id:bookingId, archived_at:archivedAt }
}

const restoreBooking=async(bookingId:string,userId:string)=>{
  const booking=await safeMaybeSingle<Json>(adminClient.from('bookings').select('*').eq('id',bookingId).maybeSingle())
  if(!booking)throw new Error('Booking not found.')
  const metadata=normalizeJsonRecord(booking.metadata)
  const originalStatus=normalizeText(metadata.trash?.original_status)
  const originalPaymentStatus=normalizeText(metadata.trash?.original_payment_status)
  // A trashed record's original status is only ever 'provisional' (only reservations can be trashed —
  // see archiveBooking) — restoring it goes back to provisional for review, or finalised as a safe
  // fallback if no original status was recorded at all.
  const nextStatus=(originalStatus && originalStatus!=='cancelled') ? originalStatus : 'finalised'
  const nextPaymentStatus=originalPaymentStatus || (normalizeText(booking.payment_status)==='cancelled' ? '' : normalizeText(booking.payment_status))
  const recordScope=normalizeText(metadata.trash?.scope) || (nextStatus==='provisional' ? 'reservation' : 'booking')
  const recordLabel=recordScope==='reservation' ? 'Reservation' : 'Booking'
  delete metadata.trash
  delete metadata.deleted_at
  const { error }=await adminClient.from('bookings').update({
    status:nextStatus,
    payment_status:nextPaymentStatus,
    cancellation_reason:null,
    metadata,
    updated_by:userId
  }).eq('id',bookingId)
  if(error)throw error
  await insertStatusHistory(bookingId,String(booking.status || ''),nextStatus,`${recordLabel} restored from trash.`,`admin:${userId}`,userId)
  await createAdminNote({ booking_id:bookingId, note:`${recordLabel} restored from trash.`, is_private:true },userId)
  await syncInvoiceForBooking(bookingId)
  return { success:true, id:bookingId }
}

const duplicateBooking=async(bookingId:string,payload:Json,userId:string)=>{
  const booking=await safeMaybeSingle<Json>(
    adminClient
      .from('bookings')
      .select('id,reference,brand_code,preferred_date,quantity,customer_notes,customer_id,service_id,services(slug),customers(full_name,email,phone)')
      .eq('id',bookingId)
      .maybeSingle()
  )
  if(!booking)throw new Error('Booking not found.')
  const duplicatePayload={
    // A copy is new work, so a retired brand's booking is copied under the brand that replaced it.
    brand_code:successorBrand(normalizeText(payload.brand_code) || normalizeText(booking.brand_code) || DEFAULT_BOOKING_BRAND),
    service_slug:normalizeText(payload.service_slug) || normalizeText((booking.services as Json | null)?.slug),
    preferred_date:normalizeText(payload.preferred_date) || normalizeText(booking.preferred_date),
    quantity:Number(payload.quantity || booking.quantity || 1),
    notes:normalizeText(payload.notes) || `Duplicated from ${normalizeText(booking.reference)}`,
    status:normalizeText(payload.status) || 'finalised',
    payment_status:normalizeText(payload.payment_status) || '',
    customer:{
      full_name:normalizeText((booking.customers as Json | null)?.full_name),
      email:normalizeText((booking.customers as Json | null)?.email),
      phone:normalizeText((booking.customers as Json | null)?.phone)
    },
    customer_name:normalizeText((booking.customers as Json | null)?.full_name),
    customer_email:normalizeText((booking.customers as Json | null)?.email),
    customer_phone:normalizeText((booking.customers as Json | null)?.phone)
  }
  return { success:true, booking:await createBooking(duplicatePayload,{ isAdmin:true, userId, brandCode:duplicatePayload.brand_code }) }
}

const rescheduleBooking=async(bookingId:string,payload:Json,userId:string)=>{
  const preferredDate=normalizeText(payload.preferred_date)
  if(!preferredDate)throw new Error('A new preferred date is required to reschedule.')
  const existing=await safeMaybeSingle<Json>(adminClient.from('bookings').select('status').eq('id',bookingId).maybeSingle())
  if(!existing)throw new Error('Booking not found.')
  // Rescheduling only ever changes the tour date — status is left exactly as it was. No `status`
  // key is included in the PATCH below, so updateBooking's workflow-authorization check (which only
  // fires when a status/payment_status change is requested) never triggers for this call.
  return updateBooking(bookingId,{
    preferred_date:preferredDate,
    reason:normalizeText(payload.reason) || 'Booking rescheduled in SkyBook',
    workflow_action:'reschedule'
  },userId)
}

const slugifyServiceName=(name:string)=>name.trim().toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,80)

// Which half of the day the guide and the skipper work on a tour, for counting trips in the Guides
// report — set on combos where each does one part (e.g. skipper on the morning boat, guide on the
// afternoon Sandwich Harbour leg). Blank means "the booking's departure time".
const normalizeCrewSlots=(value:unknown)=>{
  const record=normalizeJsonRecord(value)
  const slot=(raw:unknown)=>{ const v=normalizeText(raw).toLowerCase(); return v==='am'||v==='pm' ? v : '' }
  return { guide:slot(record.guide), skipper:slot(record.skipper) }
}

const upsertService=async(payload:Json)=>{
  // A save that does not send crew_slots keeps the tour's current setting.
  const existingService=normalizeText(payload.id) && payload.crew_slots===undefined
    ? await safeMaybeSingle<Json>(adminClient.from('services').select('metadata').eq('id',normalizeText(payload.id)).maybeSingle())
    : null
  const crewSlots=normalizeCrewSlots(payload.crew_slots ?? normalizeJsonRecord(existingService?.metadata).crew_slots)
  const categorySlug=normalizeText(payload.category_slug)||'coastal-tours'
  const { data:category }=await adminClient.from('service_categories').select('id').eq('slug',categorySlug).maybeSingle()
  const brandCodes=Array.isArray(payload.brand_codes)
    ? Array.from(new Set(payload.brand_codes.map(value=>normalizeText(value)).filter(Boolean)))
    : []
  const minimumPax=Math.max(1,Number(payload.minimum_pax||1)||1)
  const mediaGallery=normalizeServiceMedia(payload.media_urls || payload.media,normalizeText(payload.name))
  const rawSlug=normalizeText(payload.slug)||slugifyServiceName(String(payload.name||''))
  const servicePayload={
    category_id:category?.id||null,
    slug:rawSlug,
    name:normalizeText(payload.name),
    short_description:normalizeText(payload.short_description),
    full_description:normalizeText(payload.full_description||payload.short_description),
    duration_label:normalizeText(payload.duration_label),
    unit_label:'guest',
    preferred_date_mode:'required',
    base_price:Number(payload.base_price||0),
    adult_price:payload.adult_price!=null ? Number(payload.adult_price) : null,
    child_price:payload.child_price!=null ? Number(payload.child_price) : null,
    currency_code:'NAD',
    payment_mode:'deposit',
    deposit_type:'percentage',
    deposit_value:30,
    requires_manual_confirmation:true,
    is_active:Boolean(payload.is_active!==false),
    metadata:{
      category_slug:categorySlug,
      highlight_points:Array.isArray(payload.highlight_points) ? payload.highlight_points : [],
      brand_codes:brandCodes,
      minimum_pax:minimumPax,
      departure_window:normalizeText(payload.departure_window),
      pickup_time:normalizeText(payload.pickup_time),
      is_quote_only:Boolean(payload.is_quote_only),
      crew_slots:crewSlots,
      departure_times:Array.isArray(payload.departure_times)
        ? payload.departure_times.map((item:unknown)=>({
            label:normalizeText((item as Record<string,unknown>)?.label),
            time:normalizeText((item as Record<string,unknown>)?.time),
            pickup_time:normalizeText((item as Record<string,unknown>)?.pickup_time)
          })).filter((item:{label:string,time:string,pickup_time:string})=>item.label||item.time)
        : []
    },
    media:mediaGallery
  }
  if(normalizeText(payload.id)){
    const { error }=await adminClient.from('services').update(servicePayload).eq('id',normalizeText(payload.id))
    if(error)throw error
    return {success:true,id:normalizeText(payload.id)}
  }
  const { data,error }=await adminClient.from('services').insert(servicePayload).select().single()
  if(error)throw error
  return {success:true,id:data.id}
}

const lookupBooking=async(payload:Json)=>{
  const reference=normalizeText(payload.reference)
  const email=normalizeText(payload.email).toLowerCase()
  const paymentToken=normalizeText(payload.payment_token || payload.token)
  if(paymentToken){
    const { data:raw,error }=await adminClient
      .from('bookings')
      .select('id,reference,brand_code,status,payment_status,preferred_date,total_amount,amount_due_now,amount_due_later,currency_code,metadata,customers(email),services(name)')
      .filter('metadata->payment_link->>token','eq',paymentToken)
      .maybeSingle()
    if(error||!raw)throw new Error('Payment link not found.')
    const paymentLinkMeta=normalizeJsonRecord(normalizeJsonRecord(raw.metadata).payment_link)
    if(normalizeText(paymentLinkMeta.token)!==paymentToken || normalizeText(paymentLinkMeta.revoked_at)){
      throw new Error('Payment link is no longer active.')
    }
    const { data:payment }=await adminClient
      .from('payments')
      .select('provider,external_checkout_url')
      .eq('booking_id',raw.id)
      .order('created_at',{ascending:false})
      .limit(1)
      .maybeSingle()
    return {
      booking:{
        id:raw.id,
        reference:raw.reference,
        brand_code:raw.brand_code,
        status:raw.status,
        payment_status:raw.payment_status,
        preferred_date:raw.preferred_date,
        total_amount:Number(raw.total_amount||0),
        amount_due_now:Number(raw.amount_due_now||0),
        amount_due_later:Number(raw.amount_due_later||0),
        currency:raw.currency_code,
        service_name:raw.services?.name || 'Selected tour',
        payment_provider:payment?.provider || 'dpo',
        payment_url:payment?.external_checkout_url || null
      }
    }
  }
  if(!reference || !email)throw new Error('Booking reference and email are required.')
  const { data:booking,error }=await adminClient
    .from('booking_admin_overview')
    .select('*')
    .eq('reference',reference)
    .maybeSingle()
  if(error||!booking)throw new Error('Booking not found.')
  const [{ data:raw },{ data:payment }] = await Promise.all([
    adminClient.from('bookings').select('id,brand_code,lookup_email,payment_status,preferred_date,total_amount,amount_due_now,amount_due_later,currency_code').eq('reference',reference).maybeSingle(),
    adminClient.from('payments').select('provider,external_checkout_url').eq('booking_id',booking.id).order('created_at',{ascending:false}).limit(1).maybeSingle()
  ])
  if(!raw||String(raw.lookup_email).toLowerCase()!==email)throw new Error('Booking not found.')
  return {
    booking:{
      id:raw.id || booking.id,
      reference:booking.reference,
      brand_code:raw.brand_code || booking.brand_code,
      status:booking.status,
      payment_status:raw.payment_status,
      preferred_date:raw.preferred_date,
      total_amount:Number(raw.total_amount||0),
      amount_due_now:Number(raw.amount_due_now||0),
      amount_due_later:Number(raw.amount_due_later||0),
      currency:raw.currency_code,
      service_name:booking.service_name,
      payment_provider:payment?.provider || null,
      payment_url:payment?.external_checkout_url || null
    }
  }
}

const upsertEngineRow=async(table:string,payload:Json,allowedFields:string[])=>{
  const sanitized=Object.fromEntries(
    allowedFields
      .filter(field=>field in payload)
      .map(field=>[field,payload[field]])
  )
  if(normalizeText(payload.id)){
    const { error }=await adminClient.from(table).update(sanitized).eq('id',normalizeText(payload.id))
    if(error)throw error
    return { success:true, id:normalizeText(payload.id) }
  }
  const { data,error }=await adminClient.from(table).insert(sanitized).select('id').single()
  if(error)throw error
  return { success:true, id:data.id }
}

// Every row of a query, one page at a time. PostgREST returns at most 1,000 rows per request, and the
// console's reports, calendar and balances need every booking and payment, not the newest few hundred.
// Pages until one comes back empty, so a lower server row cap still reads everything.
const BOOTSTRAP_PAGE_ROWS=1000
const selectEveryRow=async(build:()=>any,max=50000)=>{
  const data:Json[]=[]
  while(data.length<max){
    const { data:page,error }=await build().range(data.length,Math.min(data.length+BOOTSTRAP_PAGE_ROWS,max)-1)
    if(error)return { data, error }
    if(!page?.length)break
    data.push(...page)
  }
  return { data, error:null }
}
const safeEveryRow=async<T>(build:()=>any,max=50000)=>safeTableSelect<T>(selectEveryRow(build,max),[])

const fetchAdminBootstrap=async(user:Json,profile:Json)=>{
  const permissions=resolveProfilePermissions(profile)
  const queueSettings=await getSettingValue('queue',DEFAULT_QUEUE_SETTINGS)
  // Fire-and-forget — don't block login on maintenance tasks
  if((queueSettings as Json).autoProcessOnBootstrap!==false){
    void processDueSystemJobs().catch(()=>{})
  }
  void syncAllReconciliationRecords(String(user.id || '')).catch(()=>{})
  const [bookingsResult,customersResult,paymentsResult,services,settings,emailTemplates,automationRules,portalSettings,integrationSettings,reportingSettings,opsTemplates,bookingFields,brands,schedules,dateRules,blackoutDates,coupons,vouchers,agents,operators,bookingAgents,bookingOperators,bookingDiscounts,resources,resourceAllocations,invoices,officeInvoices,refunds,paymentTransactions,webhookEndpoints,supportedLanguages,supportedCurrencies,customerAccounts,calendarConnections,emailLogs,statusHistory,adminNotes,bookingTasks,bookingDocuments,bookingMemories,portalRequests,staffDirectory,staffDutyAssignments,documentVersionsRaw,portalSessions,systemJobs,healthEvents,reconciliationRecords,crewMembers,crewLaunches]=await Promise.all([
    selectEveryRow(()=>adminClient
      .from('bookings')
      .select('id,reference,brand_code,status,payment_status,preferred_date,confirmed_date,quantity,adult_quantity,child_quantity,infant_quantity,total_amount,currency_code,amount_due_now,amount_due_later,source,customer_notes,cancellation_reason,metadata,created_at,updated_at,updated_by,customer_id,service_id,customers(full_name,email,phone),services(name,slug)')
      .order('created_at',{ascending:false})
      .order('id',{ascending:true})),
    adminClient.from('customers').select('id,full_name,email,phone,metadata,created_at,updated_at').order('created_at',{ascending:false}).limit(600),
    selectEveryRow(()=>adminClient.from('payments').select('id,booking_id,provider,status,amount,amount_received,currency_code,provider_reference,external_checkout_url,paid_at,metadata,created_at').order('created_at',{ascending:false}).order('id',{ascending:true})),
    fetchServices({includeInactive:true}),
    getSettingValue('config',{
      currency:'NAD',
      paymentMode:'deposit',
      defaultDepositValue:30,
      taxRate:0,
      serviceFee:0,
      supportEmail:'bookings@truetravelnam.net',
      supportPhone:'+264813224270',
      supportWhatsApp:'+264813224270',
      supportEmailsByBrand:BRAND_SUPPORT_EMAILS
    }),
    getSettingValue('email_templates',defaultEmailTemplates),
    getSettingValue('automation_rules',DEFAULT_AUTOMATION_RULES),
    getSettingValue('portal',{
      enabled:true,
      allowBookingLookup:true,
      allowSelfServiceRequests:true,
      allowDocumentDownloads:true,
      sessionDurationHours:72,
      portalBaseUrl:'/portal.html'
    }),
    getSettingValue('integrations',{
      whatsapp:{enabled:false},
      googleCalendar:{enabled:false},
      webhooks:{enabled:true},
      email:{
        from_email_by_brand:BRAND_SUPPORT_EMAILS,
        from_name_by_brand:BRAND_EMAIL_NAMES
      }
    }),
    getSettingValue('reporting',{
      defaultWindowDays:30,
      showOutstandingCommissions:true,
      showRefundExposure:true
    }),
    getSettingValue('ops_templates',DEFAULT_OPS_TEMPLATES),
    getSettingValue('booking_fields',DEFAULT_BOOKING_FORM_FIELDS),
    listBrands(),
    safeTableSelect<Json>(adminClient.from('service_operating_windows').select('*').order('day_of_week',{ascending:true})),
    safeTableSelect<Json>(adminClient.from('service_date_rules').select('*').order('created_at',{ascending:false})),
    safeTableSelect<Json>(adminClient.from('service_blackout_dates').select('*').order('starts_on',{ascending:true})),
    safeTableSelect<Json>(adminClient.from('coupons').select('*').order('created_at',{ascending:false})),
    safeTableSelect<Json>(adminClient.from('vouchers').select('*').order('created_at',{ascending:false})),
    safeTableSelect<Json>(adminClient.from('agents').select('*').order('company_name',{ascending:true})),
    safeTableSelect<Json>(adminClient.from('operators').select('*').order('company_name',{ascending:true})),
    safeTableSelect<Json>(adminClient.from('booking_agents').select('*').order('created_at',{ascending:false}).limit(400)),
    safeTableSelect<Json>(adminClient.from('booking_operators').select('*').order('created_at',{ascending:false}).limit(400)),
    safeTableSelect<Json>(adminClient.from('booking_discounts').select('*').order('created_at',{ascending:false}).limit(400)),
    safeTableSelect<Json>(adminClient.from('resources').select('*').order('name',{ascending:true})),
    safeTableSelect<Json>(adminClient.from('resource_allocations').select('*').order('allocation_date',{ascending:false}).limit(400)),
    safeTableSelect<Json>(adminClient.from('invoices').select('*').order('created_at',{ascending:false}).limit(400)),
    safeTableSelect<Json>(adminClient.from('office_invoices').select('*').order('created_at',{ascending:false}).limit(300)),
    safeTableSelect<Json>(adminClient.from('refunds').select('*').order('created_at',{ascending:false}).limit(300)),
    safeEveryRow<Json>(()=>adminClient.from('payment_transactions').select('*').order('created_at',{ascending:false}).order('id',{ascending:true})),
    safeTableSelect<Json>(adminClient.from('webhook_endpoints').select('*').order('created_at',{ascending:false})),
    safeTableSelect<Json>(adminClient.from('supported_languages').select('*').order('code',{ascending:true})),
    safeTableSelect<Json>(adminClient.from('supported_currencies').select('*').order('code',{ascending:true})),
    safeTableSelect<Json>(adminClient.from('customer_accounts').select('*').order('created_at',{ascending:false}).limit(400)),
    safeTableSelect<Json>(adminClient.from('calendar_sync_connections').select('*').order('created_at',{ascending:false})),
    safeTableSelect<Json>(adminClient.from('email_logs').select('*').order('created_at',{ascending:false}).limit(300)),
    safeTableSelect<Json>(adminClient.from('booking_status_history').select('*').order('created_at',{ascending:false}).limit(400)),
    safeTableSelect<Json>(adminClient.from('admin_notes').select('*').order('created_at',{ascending:false}).limit(300)),
    safeTableSelect<Json>(adminClient.from('booking_tasks').select('*').order('created_at',{ascending:false}).limit(300)),
    safeTableSelect<Json>(adminClient.from('booking_documents').select('*').order('created_at',{ascending:false}).limit(200)),
    safeTableSelect<Json>(adminClient.from('booking_memories').select('*').order('created_at',{ascending:false}).limit(200)),
    safeTableSelect<Json>(adminClient.from('booking_portal_requests').select('*').order('created_at',{ascending:false}).limit(200)),
    safeTableSelect<Json>(adminClient.from('app_users').select('id,full_name,role,is_active').order('full_name',{ascending:true})),
    safeTableSelect<Json>(adminClient.from('staff_duty_assignments').select('*').order('week_start',{ascending:false}).limit(2000)),
    safeTableSelect<Json>(adminClient.from('booking_document_versions').select('*').order('created_at',{ascending:false}).limit(150)),
    safeTableSelect<Json>(adminClient.from('customer_portal_sessions').select('*').order('created_at',{ascending:false}).limit(200)),
    safeTableSelect<Json>(adminClient.from('system_jobs').select('*').order('created_at',{ascending:false}).limit(200)),
    safeTableSelect<Json>(adminClient.from('system_health_events').select('*').order('created_at',{ascending:false}).limit(200)),
    safeTableSelect<Json>(adminClient.from('reconciliation_records').select('*').order('created_at',{ascending:false}).limit(400)),
    safeTableSelect<Json>(adminClient.from('crew_members').select('*').order('name',{ascending:true})),
    safeEveryRow<Json>(()=>adminClient.from('crew_launches').select('*').order('trip_date',{ascending:false}).order('id',{ascending:true}))
  ])
  if(bookingsResult.error)throw bookingsResult.error
  if(customersResult.error)throw customersResult.error
  if(paymentsResult.error)throw paymentsResult.error

  const bookings=(bookingsResult.data||[]).map(row=>{
    const metadata=normalizeJsonRecord(row.metadata)
    const customerSnapshot=normalizeJsonRecord(metadata.customer_snapshot)
    return {
      id:row.id,
      reference:row.reference,
      brand_code:row.brand_code || 'true-travel',
      status:row.status,
      payment_status:row.payment_status,
      preferred_date:row.preferred_date,
      confirmed_date:row.confirmed_date,
      quantity:row.quantity,
      adult_quantity:Number(row.adult_quantity||0),
      child_quantity:Number(row.child_quantity||0),
      infant_quantity:Number(row.infant_quantity||0),
      total_amount:Number(row.total_amount||0),
      currency:row.currency_code,
      amount_due_now:Number(row.amount_due_now||0),
      amount_due_later:Number(row.amount_due_later||0),
      source:row.source || 'website',
      cancellation_reason:row.cancellation_reason || '',
      metadata,
      customer_name:normalizeText(customerSnapshot.full_name)||row.customers?.full_name||'',
      customer_email:realEmail(normalizeText(customerSnapshot.email)||row.customers?.email||''),
      customer_phone:normalizeText(customerSnapshot.phone)||row.customers?.phone||'',
      service_name:row.services?.name||'',
      service_slug:row.services?.slug||'',
      customer_notes:row.customer_notes||'',
      customer_id:row.customer_id || null,
      service_id:row.service_id || null,
      updated_at:row.updated_at || row.created_at,
      updated_by:row.updated_by || null,
      created_at:row.created_at
    }
  })
  const bookingsByCustomer=new Map<string,{
    booking_count:number
    last_booking_reference:string
    last_booking_date:string
    brand_codes:Set<string>
    booking_sources:Set<string>
    last_brand_code:string
    last_source:string
  }>()
  for(const booking of bookings){
    const key=String(booking.customer_id || booking.customer_email || '')
    if(!key)continue
    const current=bookingsByCustomer.get(key)||{
      booking_count:0,
      last_booking_reference:'',
      last_booking_date:'',
      brand_codes:new Set<string>(),
      booking_sources:new Set<string>(),
      last_brand_code:'',
      last_source:''
    }
    current.booking_count+=1
    if(!current.last_booking_reference){
      current.last_booking_reference=String(booking.reference || '')
      current.last_booking_date=String(booking.created_at || booking.preferred_date || '')
      current.last_brand_code=String(booking.brand_code || '')
      current.last_source=String(booking.source || booking.metadata?.source || '')
    }
    if(booking.brand_code)current.brand_codes.add(String(booking.brand_code))
    const bookingSource=String(booking.source || booking.metadata?.source || '')
    if(bookingSource)current.booking_sources.add(bookingSource)
    bookingsByCustomer.set(key,current)
  }
  const customers=(customersResult.data||[]).map(customer=>{
    const metadata=normalizeJsonRecord(customer.metadata)
    const summary=bookingsByCustomer.get(String(customer.id || customer.email || ''))
      || bookingsByCustomer.get(String(customer.email || ''))
    return ({
      ...customer,
      metadata,
      booking_count:summary?.booking_count||0,
      last_booking_reference:summary?.last_booking_reference||'',
      last_booking_date:summary?.last_booking_date||'',
      last_brand_code:summary?.last_brand_code||normalizeText(metadata.last_brand_code),
      last_source:summary?.last_source||normalizeText(metadata.last_booking_source),
      brand_codes:Array.from(summary?.brand_codes || new Set(mergeNormalizedTextSet(metadata.brand_codes))),
      booking_sources:Array.from(summary?.booking_sources || new Set(mergeNormalizedTextSet(metadata.booking_sources))),
      latest_customer_note:normalizeText(metadata.latest_customer_note)
    })
  })
  const payments=(paymentsResult.data||[]).map(payment=>{
    const booking=bookings.find(row=>row.id===payment.booking_id)
    const metadata=normalizeJsonRecord(payment.metadata)
    const latestManualPayment=normalizeJsonRecord(metadata.latest_manual_payment)
    return {
      id:payment.id,
      booking_id:payment.booking_id,
      reference:booking?.reference||'',
      provider:payment.provider,
      payment_type:normalizeText(latestManualPayment.payment_type) || normalizeText(metadata.payment_type),
      status:payment.status,
      amount:Number(payment.amount||0),
      amount_received:Number(payment.amount_received||0),
      currency:payment.currency_code,
      currency_code:payment.currency_code,
      provider_reference:payment.provider_reference || null,
      external_checkout_url:payment.external_checkout_url || null,
      paid_at:payment.paid_at || null,
      metadata,
      created_at:payment.created_at
    }
  })
  const adminUsers=permissions.admin_users ? await listSkybookAdminUsers() : []
  const canSeeBookings=permissions.bookings || permissions.dashboard || permissions.calendar || permissions.reports
  const canSeeCustomers=permissions.customers || permissions.bookings
  const canSeePayments=permissions.payments || permissions.dashboard || permissions.reports || permissions.finance
  const canSeeServices=permissions.services || permissions.bookings || permissions.engine
  const canSeeEngine=permissions.engine || permissions.calendar
  const canSeeFinance=permissions.finance || permissions.dashboard || permissions.reports
  const canSeeReconciliation=permissions.reconciliation || permissions.finance || permissions.reports
  const canSeeHealth=permissions.health || permissions.dashboard
  const canSeeEmails=permissions.emails || permissions.bookings
  const canSeeAssignments=permissions.bookings || permissions.engine || permissions.finance || permissions.dashboard
  // Signed URLs generated on demand via /admin/documents/:id/url — not blocking bootstrap
  const documentVersions=documentVersionsRaw||[]
  const bookingMemoriesWithLinks=bookingMemories||[]
  const safeReports=permissions.reports ? buildReports({
    bookings,
    payments,
    invoices,
    officeInvoices,
    refunds
  }) : { overview:{}, status_breakdown:[], recent_guest_invoices:[], recent_office_invoices:[], recent_refunds:[] }
  return {
    user,
    profile:{...profile,effective_permissions:permissions},
    brands,
    bookings:canSeeBookings ? bookings : [],
    customers:canSeeCustomers ? customers : [],
    payments:canSeePayments ? payments : [],
    services:canSeeServices ? services : [],
    settings:permissions.settings ? settings : {},
    booking_form_fields:canSeeBookings ? normalizeBookingFieldDefinitions(bookingFields) : [],
    email_templates:permissions.emails ? emailTemplates : {},
    ops_templates:canSeeBookings ? opsTemplates : DEFAULT_OPS_TEMPLATES,
    automation_rules:automationRules,
    portal_settings:portalSettings,
    queue_settings:queueSettings,
    integration_settings:integrationSettings,
    reporting_settings:reportingSettings,
    schedules:canSeeEngine ? schedules : [],
    date_rules:canSeeEngine ? dateRules : [],
    blackout_dates:canSeeEngine ? blackoutDates : [],
    coupons:canSeeEngine ? coupons : [],
    vouchers:canSeeEngine ? vouchers : [],
    agents:(canSeeEngine || canSeeFinance) ? agents : [],
    operators:canSeeAssignments ? operators : [],
    booking_agents:canSeeAssignments ? bookingAgents : [],
    booking_operators:canSeeAssignments ? bookingOperators : [],
    booking_discounts:canSeeBookings ? bookingDiscounts : [],
    resources:canSeeEngine ? resources : [],
    resource_allocations:canSeeEngine ? resourceAllocations : [],
    invoices:canSeePayments ? invoices : [],
    office_invoices:canSeeFinance ? officeInvoices : [],
    refunds:canSeeFinance ? refunds : [],
    payment_transactions:canSeePayments ? paymentTransactions : [],
    webhook_endpoints:permissions.settings ? webhookEndpoints : [],
    supported_languages:supportedLanguages,
    supported_currencies:supportedCurrencies,
    customer_accounts:customerAccounts,
    calendar_connections:permissions.settings ? calendarConnections : [],
    email_logs:canSeeEmails ? emailLogs : [],
    status_history:canSeeBookings ? statusHistory : [],
    admin_notes:canSeeBookings ? adminNotes : [],
    booking_tasks:canSeeBookings ? bookingTasks : [],
    booking_documents:canSeeBookings ? bookingDocuments : [],
    booking_memories:canSeeBookings ? bookingMemoriesWithLinks : [],
    booking_document_versions:canSeeBookings ? documentVersions : [],
    portal_requests:canSeeBookings ? portalRequests : [],
    portal_sessions:canSeeBookings ? portalSessions : [],
    staff_directory:canSeeBookings ? staffDirectory : [],
    staff_duty_assignments:canSeeBookings ? staffDutyAssignments : [],
    crew_members:canSeeBookings ? crewMembers : [],
    crew_launches:canSeeBookings ? crewLaunches : [],
    lifecycle_rules:BOOKING_STATUS_TRANSITIONS,
    system_jobs:canSeeHealth ? systemJobs : [],
    health_events:canSeeHealth ? healthEvents : [],
    reconciliation_records:canSeeReconciliation ? reconciliationRecords : [],
    admin_users:adminUsers,
    permission_catalog:SKYBOOK_PERMISSION_CATALOG,
    role_defaults:SKYBOOK_ROLE_DEFAULTS,
    reports:safeReports
  }
}

const resendBookingEmail=async(bookingId:string,userId:string)=>{
  throw new Error('SkyBook guest email sending is disabled. True Travel reservation received emails are the only automatic guest emails.')
}

const sendBookingCustomEmail=async(bookingId:string,payload:Json,userId:string)=>{
  throw new Error('SkyBook guest email sending is disabled. Generate a payment link on the booking instead.')
}

const generateBookingPaymentLink=async(bookingId:string,payload:Json,userId:string)=>{
  const { booking, brand }=await loadBookingEmailContext(bookingId)
  if(!booking)throw new Error('Booking not found.')
  if(normalizeText(booking.brand_code)!=='true-travel')throw new Error('Payment links are currently enabled for True Travel bookings only.')
  const currentMetadata=normalizeJsonRecord(booking.metadata)
  const existingPaymentLink=normalizeJsonRecord(currentMetadata.payment_link)
  const shouldReuse=Boolean(payload.reuse_existing!==false && normalizeText(existingPaymentLink.url) && normalizeText(existingPaymentLink.token) && !normalizeText(existingPaymentLink.revoked_at))
  const paymentToken=shouldReuse ? normalizeText(existingPaymentLink.token) : crypto.randomUUID()
  const paymentLink=buildBookingPaymentPageUrl({...booking,metadata:{...currentMetadata,payment_link:{...existingPaymentLink,token:paymentToken}}},brand,paymentToken)
  // Generating a payment link never changes the booking's lifecycle status, and must not clobber a
  // real recorded payment method with a placeholder value — only touch payment_status if nothing
  // has been recorded yet.
  const currentPaymentStatus=normalizeText(booking.payment_status)
  const nextPaymentStatus=currentPaymentStatus || ''
  const { error }=await adminClient.from('bookings').update({
    payment_status:nextPaymentStatus,
    metadata:{
      ...currentMetadata,
      payment_link:{
        ...existingPaymentLink,
        token:paymentToken,
        url:paymentLink,
        generated_at:nowIso(),
        generated_by:userId,
        reference:normalizeText(booking.reference),
        amount:Number(booking.amount_due_now || booking.total_amount || 0),
        currency_code:normalizeText(booking.currency_code) || 'NAD',
        payment_provider:'dpo',
        payment_page:normalizeText(brand?.code)==='iventure' ? 'iventure' : 'true_travel'
      }
    },
    updated_by:userId
  }).eq('id',bookingId)
  if(error)throw error
  await createAdminNote({ booking_id:bookingId, note:'Payment link generated and added to booking.', is_private:true },userId)
  await syncInvoiceForBooking(bookingId)
  return { success:true, status:booking.status, payment_status:nextPaymentStatus, payment_link:paymentLink, payment_token:paymentToken }
}

// ── Site analytics ──────────────────────────────────────────────────────────
// Visits arrive from a tiny first-party beacon on the public sites. No IP and
// no cookies: the visitor id is a random string the browser keeps in
// localStorage, and geography comes from the browser's own timezone.

const ANALYTICS_TEXT_LIMIT=300

const clampAnalyticsText=(value:unknown,limit=ANALYTICS_TEXT_LIMIT)=>normalizeText(value).slice(0,limit)

const clampNumber=(value:unknown,min:number,max:number)=>{
  const n=Number(value)
  if(!Number.isFinite(n))return min
  return Math.max(min,Math.min(max,Math.round(n)))
}

const recordSiteEvent=async(payload:Json,brandCode:string)=>{
  const sessionId=clampAnalyticsText(payload.session_id,64)
  if(!sessionId)return { ok:false }
  const { error }=await adminClient.from('site_events').insert({
    brand_code:brandCode || 'true-travel',
    visitor_id:clampAnalyticsText(payload.visitor_id,64),
    session_id:sessionId,
    event_type:clampAnalyticsText(payload.event_type,40) || 'click',
    label:clampAnalyticsText(payload.label,200),
    href:clampAnalyticsText(payload.href,300),
    path:clampAnalyticsText(payload.path,500)
  })
  return { ok:!error }
}

const classifyReferrer=(referrerHost:string,selfHost:string,utmMedium:string)=>{
  const host=referrerHost.toLowerCase()
  const medium=utmMedium.toLowerCase()
  if(medium==='cpc'||medium==='ppc'||medium==='paid')return 'paid'
  if(medium==='email')return 'email'
  if(!host)return 'direct'
  if(selfHost && (host===selfHost || host.endsWith('.'+selfHost)))return 'internal'
  if(/(^|\.)(google|bing|yahoo|duckduckgo|ecosia|baidu|yandex|brave)\./.test(host))return 'search'
  if(/(^|\.)(facebook|instagram|twitter|x|t|linkedin|pinterest|reddit|tiktok|youtube|whatsapp|telegram|snapchat)\./.test(host))return 'social'
  return 'referral'
}

// ── Where a visit came from, by platform ────────────────────────────────────
// Explicit utm tags win, then the in-app browser the page opened in (TikTok, Instagram and Facebook
// open links inside their own apps and say so in the user agent), then the ad click id the platform
// appended, then the referring site. Works on stored visits, so older traffic is classified too.
const SITE_HOSTS:Record<string,string[]>={ 'iventure':['iventuretours.net'], 'true-travel':['truetravelnam.net'] }
const UTM_SOURCE_NAMES:[RegExp,string][]=[
  [/^(fb|facebook|meta|facebook\.com|m\.facebook\.com|l\.facebook\.com|lm\.facebook\.com)$/,'Facebook'],
  [/^(ig|insta|instagram|instagram\.com|l\.instagram\.com)$/,'Instagram'],
  [/^(tt|tiktok|tik ?tok|tiktok\.com|tiktok_ads|tiktokads)$/,'TikTok'],
  [/^(messenger)$/,'Messenger'],
  [/^(wa|whatsapp|whats ?app)$/,'WhatsApp'],
  [/^(google|google ?ads|googleads|adwords|google\.com)$/,'Google'],
  [/^(bing|microsoft|microsoft ?ads)$/,'Bing'],
  [/^(chatgpt|chatgpt\.com|openai)$/,'ChatGPT'],
  [/^(youtube|yt)$/,'YouTube'],
  [/^(x|twitter)$/,'X (Twitter)'],
  [/^(linkedin)$/,'LinkedIn'],
  [/^(pinterest)$/,'Pinterest'],
  [/^(snapchat|snap)$/,'Snapchat'],
  [/^(email|newsletter|mailchimp|e-?mail)$/,'Email']
]
const HOST_SOURCE_NAMES:[RegExp,string][]=[
  [/(^|\.)tiktok\.com$|^com\.zhiliaoapp\.musically|^com\.ss\.android\.ugc/,'TikTok'],
  [/(^|\.)instagram\.com$|^com\.instagram\./,'Instagram'],
  [/(^|\.)messenger\.com$|^com\.facebook\.orca/,'Messenger'],
  [/(^|\.)(facebook\.com|fb\.com|fb\.me)$|^com\.facebook\./,'Facebook'],
  [/(^|\.)whatsapp\.(com|net)$|^l\.wl\.co$|^com\.whatsapp/,'WhatsApp'],
  [/(^|\.)(doubleclick\.net|googlesyndication\.com|googleadservices\.com)$/,'Google'],
  [/(^|\.)gemini\.google\.com$/,'Gemini'],
  [/(^|\.)google\.[a-z.]+$|^com\.google\.android\.googlequicksearchbox/,'Google'],
  [/(^|\.)bing\.com$/,'Bing'],
  [/(^|\.)yahoo\.[a-z.]+$/,'Yahoo'],
  [/(^|\.)duckduckgo\.com$/,'DuckDuckGo'],
  [/(^|\.)ecosia\.org$/,'Ecosia'],
  [/(^|\.)(chatgpt\.com|chat\.openai\.com)$/,'ChatGPT'],
  [/(^|\.)perplexity\.ai$/,'Perplexity'],
  [/(^|\.)copilot\.microsoft\.com$/,'Copilot'],
  [/(^|\.)youtube\.com$|^com\.google\.android\.youtube/,'YouTube'],
  [/(^|\.)(t\.co|x\.com|twitter\.com)$/,'X (Twitter)'],
  [/(^|\.)linkedin\.com$|^lnkd\.in$/,'LinkedIn'],
  [/(^|\.)pinterest\.[a-z.]+$/,'Pinterest'],
  [/(^|\.)reddit\.com$|^com\.reddit\./,'Reddit'],
  [/(^|\.)snapchat\.com$/,'Snapchat'],
  [/(^|\.)tripadvisor\.[a-z.]+$/,'TripAdvisor'],
  [/(^|\.)getyourguide\.[a-z.]+$/,'GetYourGuide'],
  [/(^|\.)viator\.com$/,'Viator'],
  [/(^|\.)booking\.com$/,'Booking.com']
]
const SOURCE_CHANNELS:Record<string,string>={
  'TikTok':'social','Instagram':'social','Facebook':'social','Facebook or Instagram':'social','YouTube':'social',
  'X (Twitter)':'social','LinkedIn':'social','Pinterest':'social','Reddit':'social','Snapchat':'social',
  'WhatsApp':'messaging','Messenger':'messaging',
  'Google':'search','Bing':'search','Yahoo':'search','DuckDuckGo':'search','Ecosia':'search',
  'ChatGPT':'ai','Perplexity':'ai','Gemini':'ai','Copilot':'ai',
  'TripAdvisor':'travel','GetYourGuide':'travel','Viator':'travel','Booking.com':'travel',
  'Email':'email','Direct':'direct'
}
// Ad click ids: these are only added to clicks on a paid ad (fbclid is not — Meta adds it to every link).
const PAID_CLICK_IDS:Record<string,string>={ ttclid:'TikTok', gclid:'Google', gbraid:'Google', wbraid:'Google', msclkid:'Bing', twclid:'X (Twitter)', li_fat_id:'LinkedIn', sccid:'Snapchat' }
const nameFrom=(list:[RegExp,string][],value:string)=>list.find(([pattern])=>pattern.test(value))?.[1] || ''
type VisitSource={ source:string, channel:string, paid:boolean, campaign:string, medium:string }
const visitSource=(input:{ referrer_host?:unknown, utm_source?:unknown, utm_medium?:unknown, utm_campaign?:unknown, query?:unknown, in_app?:unknown, click_id?:unknown },brandCode:string):VisitSource=>{
  const host=normalizeText(input.referrer_host).toLowerCase().replace(/^www\./,'')
  const own=(SITE_HOSTS[brandCode] || Object.values(SITE_HOSTS).flat()).some(site=>host===site || host.endsWith('.'+site))
  const utmSource=normalizeText(input.utm_source).toLowerCase()
  const medium=normalizeText(input.utm_medium).toLowerCase()
  const campaign=normalizeText(input.utm_campaign)
  const query=normalizeText(input.query).toLowerCase()
  const clickIds=new Set<string>(normalizeText(input.click_id).toLowerCase() ? [normalizeText(input.click_id).toLowerCase()] : [])
  for(const id of [...Object.keys(PAID_CLICK_IDS),'fbclid'])if(new RegExp(`[?&]${id}=`).test(query))clickIds.add(id)
  const paidClick=[...clickIds].find(id=>PAID_CLICK_IDS[id])
  const hostName=host && !own ? (nameFrom(HOST_SOURCE_NAMES,host) || host) : ''
  let source=''
  if(utmSource)source=nameFrom(UTM_SOURCE_NAMES,utmSource) || nameFrom(HOST_SOURCE_NAMES,utmSource) || normalizeText(input.utm_source)
  if(!source)source=normalizeText(input.in_app)
  if(!source&&paidClick)source=PAID_CLICK_IDS[paidClick]
  if(!source&&clickIds.has('fbclid'))source=['Facebook','Instagram','Messenger'].includes(hostName) ? hostName : 'Facebook or Instagram'
  if(!source)source=hostName || 'Direct'
  if(medium==='email')source=source==='Direct' ? 'Email' : source
  const base=SOURCE_CHANNELS[source] || (medium==='email' ? 'email' : 'referral')
  const paid=/(^|[^a-z])(cpc|ppc|cpm|paid|ads?|paidsocial|paid_social|sponsored|boost(ed)?)([^a-z]|$)/.test(medium)
    || Boolean(paidClick)
    || /(^|\.)(doubleclick\.net|googlesyndication\.com|googleadservices\.com)$/.test(host)
  const channel=paid&&['social','search','referral','direct','ai'].includes(base)
    ? (base==='social' ? 'paid_social' : 'paid_ads')
    : base
  return { source, channel, paid, campaign, medium }
}

const recordSiteVisit=async(payload:Json,brandCode:string)=>{
  const referrer=clampAnalyticsText(payload.referrer,500)
  let referrerHost=''
  try{ referrerHost=referrer ? new URL(referrer).hostname.replace(/^www\./,'') : '' }catch{ referrerHost='' }
  const selfHost=clampAnalyticsText(payload.host).replace(/^www\./,'').toLowerCase()
  const utmMedium=clampAnalyticsText(payload.utm_medium,100)
  const row={
    brand_code:brandCode || 'true-travel',
    visitor_id:clampAnalyticsText(payload.visitor_id,64),
    session_id:clampAnalyticsText(payload.session_id,64),
    is_new_visitor:payload.is_new_visitor===true,
    path:clampAnalyticsText(payload.path,500) || '/',
    page_title:clampAnalyticsText(payload.title,300),
    query_string:clampAnalyticsText(payload.query,500),
    referrer,
    referrer_host:referrerHost,
    referrer_type:classifyReferrer(referrerHost,selfHost,utmMedium),
    utm_source:clampAnalyticsText(payload.utm_source,100),
    utm_medium:utmMedium,
    utm_campaign:clampAnalyticsText(payload.utm_campaign,100),
    utm_term:clampAnalyticsText(payload.utm_term,100),
    utm_content:clampAnalyticsText(payload.utm_content,100),
    in_app:clampAnalyticsText(payload.in_app,40),
    country:clampAnalyticsText(payload.country,100),
    timezone:clampAnalyticsText(payload.timezone,100),
    language:clampAnalyticsText(payload.language,20),
    device_type:clampAnalyticsText(payload.device_type,20),
    browser:clampAnalyticsText(payload.browser,40),
    browser_version:clampAnalyticsText(payload.browser_version,20),
    os:clampAnalyticsText(payload.os,40),
    os_version:clampAnalyticsText(payload.os_version,20),
    screen_width:clampNumber(payload.screen_width,0,20000),
    screen_height:clampNumber(payload.screen_height,0,20000),
    viewport_width:clampNumber(payload.viewport_width,0,20000),
    viewport_height:clampNumber(payload.viewport_height,0,20000),
    orientation:clampAnalyticsText(payload.orientation,20),
    is_entry:payload.is_entry===true,
    landing_path:clampAnalyticsText(payload.landing_path,500),
    connection_type:clampAnalyticsText(payload.connection_type,20),
    device_memory_gb:clampNumber(payload.device_memory_gb,0,1024),
    cpu_cores:clampNumber(payload.cpu_cores,0,256),
    is_touch:payload.is_touch===true,
    prefers_dark:payload.prefers_dark===true,
    prefers_reduced_motion:payload.prefers_reduced_motion===true,
    local_hour:Number.isFinite(Number(payload.local_hour)) ? clampNumber(payload.local_hour,0,23) : -1,
    // Page speed is capped at two minutes: anything above is a stalled tab,
    // not a real load, and would wreck the averages.
    ttfb_ms:clampNumber(payload.ttfb_ms,0,120000),
    dom_ready_ms:clampNumber(payload.dom_ready_ms,0,120000),
    load_ms:clampNumber(payload.load_ms,0,120000),
    fcp_ms:clampNumber(payload.fcp_ms,0,120000)
  }
  if(!row.visitor_id||!row.session_id)return { ok:false }
  const { error }=await adminClient.from('site_visits').insert(row)
  if(error)return { ok:false }
  return { ok:true }
}

// Second beacon, fired when the visitor leaves: fills in how long they stayed.
const recordSiteVisitEngagement=async(payload:Json)=>{
  const sessionId=clampAnalyticsText(payload.session_id,64)
  const path=clampAnalyticsText(payload.path,500)
  if(!sessionId||!path)return { ok:false }
  const durationMs=Math.max(0,Math.min(7200000,Number(payload.duration_ms)||0))
  const { data }=await adminClient.from('site_visits')
    .select('id')
    .eq('session_id',sessionId)
    .eq('path',path)
    .order('created_at',{ascending:false})
    .limit(1)
  const visitId=Array.isArray(data)&&data.length ? String((data[0] as Json).id||'') : ''
  if(!visitId)return { ok:false }
  const engagedMs=Math.max(0,Math.min(7200000,Number(payload.engaged_ms)||0))
  await adminClient.from('site_visits').update({
    duration_ms:durationMs,
    engaged_ms:engagedMs,
    max_scroll_pct:Math.max(0,Math.min(100,Number(payload.max_scroll_pct)||0)),
    // Ten seconds of *visible* attention is engagement, not a bounce. Elapsed
    // time is a poor proxy — a forgotten background tab would count as engaged.
    is_bounce:(engagedMs||durationMs)<10000
  }).eq('id',visitId)
  return { ok:true }
}

const tallyBy=(rows:Json[],key:string,limit=15)=>{
  const counts=new Map<string,number>()
  for(const row of rows){
    const value=normalizeText((row as Json)[key]) || 'Unknown'
    counts.set(value,(counts.get(value)||0)+1)
  }
  return [...counts.entries()]
    .map(([label,count])=>({ label, count }))
    .sort((a,b)=>b.count-a.count)
    .slice(0,limit)
}

const avgOf=(values:number[])=>values.length ? Math.round(values.reduce((a,b)=>a+b,0)/values.length) : 0
const medianOf=(values:number[])=>{
  if(!values.length)return 0
  const sorted=[...values].sort((a,b)=>a-b)
  const mid=Math.floor(sorted.length/2)
  return sorted.length%2 ? sorted[mid] : Math.round((sorted[mid-1]+sorted[mid])/2)
}
const pctChange=(now:number,before:number)=>{
  if(!before)return now ? 100 : 0
  return Number((((now-before)/before)*100).toFixed(1))
}

// PostgREST returns at most the project's "max rows" (1,000 by default) per request, whatever
// .limit() asks for — so a busy window read in one go silently stops at 1,000 rows. Read it a page
// at a time instead. `build` must return a fresh query with a stable order (ending on a unique
// column), or pages can overlap or skip rows.
const ANALYTICS_PAGE_ROWS=1000
const selectAllRows=async<T>(build:()=>any,max:number)=>{
  const out:T[]=[]
  while(out.length<max){
    const page=await safeTableSelect<T>(build().range(out.length,Math.min(out.length+ANALYTICS_PAGE_ROWS,max)-1),[])
    if(!page.length)break
    out.push(...page)
  }
  return out
}

// One pass over a window of visits, reduced to the numbers the dashboard shows.
const summariseVisits=(rows:Json[])=>{
  const visitors=new Set<string>()
  const newVisitors=new Set<string>()
  const sessionViews=new Map<string,number>()
  const engaged=new Set<string>()
  const durations:number[]=[]
  let engagedTotal=0
  for(const row of rows){
    const visitorId=normalizeText(row.visitor_id)
    const sessionId=normalizeText(row.session_id)
    if(visitorId)visitors.add(visitorId)
    if(visitorId&&row.is_new_visitor===true)newVisitors.add(visitorId)
    if(sessionId)sessionViews.set(sessionId,(sessionViews.get(sessionId)||0)+1)
    const engagedMs=Number(row.engaged_ms||0) || Number(row.duration_ms||0)
    if(engagedMs>0){ durations.push(engagedMs); engagedTotal+=engagedMs }
    if(sessionId&&engagedMs>=10000)engaged.add(sessionId)
  }
  // A bounce is one quick page: going on to a second page is engagement however fast it was.
  for(const [sessionId,views] of sessionViews)if(views>1)engaged.add(sessionId)
  const sessionCount=sessionViews.size
  return {
    page_views:rows.length,
    visitors:visitors.size,
    sessions:sessionCount,
    engaged_sessions:engaged.size,
    bounce_rate:sessionCount ? Number((((sessionCount-engaged.size)/sessionCount)*100).toFixed(1)) : 0,
    views_per_session:sessionCount ? Number((rows.length/sessionCount).toFixed(2)) : 0,
    avg_duration_seconds:durations.length ? Math.round(avgOf(durations)/1000) : 0,
    median_duration_seconds:durations.length ? Math.round(medianOf(durations)/1000) : 0,
    total_engaged_minutes:Math.round(engagedTotal/60000),
    new_visitors:newVisitors.size
  }
}

const buildSiteAnalytics=async(brandCode:string,fromDate:string,toDate:string)=>{
  const fromMs=new Date(fromDate).getTime()
  const toMs=new Date(toDate).getTime()
  const windowMs=Math.max(86400000,toMs-fromMs)
  // The immediately preceding window of the same length, for the deltas.
  const prevFrom=new Date(fromMs-windowMs).toISOString()
  const prevTo=new Date(fromMs-1).toISOString()

  // Distinguish "no visits yet" from "the migration has not been run": both
  // otherwise surface as a confident zero, which is how a missing table gets
  // mistaken for missing traffic.
  const probe=await adminClient.from('site_visits').select('id').limit(1)
  const probeCode=String(normalizeJsonRecord((probe as Json)?.error).code || '')
  const visitsTableMissing=['42P01','PGRST205','PGRST106'].includes(probeCode)

  // Oldest first: the per-session passes below take a session's last row as its exit page and
  // read its paths in order as the journey. It also keeps paging stable while new visits arrive.
  const [rows,prevRows,events,bookings]=await Promise.all([
    selectAllRows<Json>(()=>adminClient.from('site_visits').select('*')
      .eq('brand_code',brandCode).gte('created_at',fromDate).lte('created_at',toDate)
      .order('created_at',{ascending:true}).order('id',{ascending:true}),50000),
    selectAllRows<Json>(()=>adminClient.from('site_visits').select('session_id,visitor_id,duration_ms,engaged_ms,is_new_visitor,is_entry,created_at,referrer_host,utm_source,utm_medium,utm_campaign,query_string,in_app')
      .eq('brand_code',brandCode).gte('created_at',prevFrom).lte('created_at',prevTo)
      .order('created_at',{ascending:true}).order('id',{ascending:true}),50000),
    selectAllRows<Json>(()=>adminClient.from('site_events').select('*')
      .eq('brand_code',brandCode).gte('created_at',fromDate).lte('created_at',toDate)
      .order('created_at',{ascending:true}).order('id',{ascending:true}),50000),
    // A site's bookings are the ones booked on it. Bookings from the True Travel website are Iventure
    // bookings now, but metadata.site_brand says they came from that site, not this one, and they are
    // left out so the site's visits and its bookings still match up.
    selectAllRows<Json>(()=>adminClient.from('bookings')
      .select('id,reference,total_amount,currency_code,status,payment_status,source,preferred_date,confirmed_date,quantity,created_at,metadata,brand_code,customers(full_name,email,phone),services(name)')
      .eq('brand_code',brandCode).gte('created_at',fromDate).lte('created_at',toDate)
      .order('created_at',{ascending:true}).order('id',{ascending:true}),5000)
      .then(rows=>rows.filter((booking:Json)=>{
        const site=normalizeText(normalizeJsonRecord(booking.metadata).site_brand)
        return !site || site===brandCode
      }))
  ])

  const totals=summariseVisits(rows)
  const prevTotals=summariseVisits(prevRows)

  // ── Time series and cyclical patterns ────────────────────────────────────
  const byDay=new Map<string,{views:number,visitors:Set<string>,sessions:Set<string>,newVisitors:number}>()
  const byHour=new Array(24).fill(0)
  const byLocalHour=new Array(24).fill(0)
  const byWeekday=new Array(7).fill(0)
  const heat=new Array(7).fill(0).map(()=>new Array(24).fill(0))
  const sessionFirst=new Map<string,Json>()
  const sessionLast=new Map<string,Json>()
  const sessionPaths=new Map<string,string[]>()
  const perPage=new Map<string,{views:number,engaged:number[],scroll:number[],entries:number,exits:number}>()
  const scrollBuckets={ '0–25%':0, '25–50%':0, '50–75%':0, '75–100%':0 }
  const timeBuckets={ 'Under 10s':0, '10–30s':0, '30s–2m':0, '2–5m':0, 'Over 5m':0 }
  const speedTtfb:number[]=[]; const speedFcp:number[]=[]; const speedLoad:number[]=[]

  for(const row of rows){
    const created=new Date(String(row.created_at||''))
    if(!Number.isNaN(created.getTime())){
      const day=created.toISOString().slice(0,10)
      const bucket=byDay.get(day) || { views:0, visitors:new Set<string>(), sessions:new Set<string>(), newVisitors:0 }
      bucket.views+=1
      if(normalizeText(row.visitor_id))bucket.visitors.add(normalizeText(row.visitor_id))
      if(normalizeText(row.session_id))bucket.sessions.add(normalizeText(row.session_id))
      if(row.is_new_visitor===true)bucket.newVisitors+=1
      byDay.set(day,bucket)
      byHour[created.getUTCHours()]+=1
      byWeekday[created.getUTCDay()]+=1
      heat[created.getUTCDay()][created.getUTCHours()]+=1
    }
    const localHour=Number(row.local_hour)
    if(Number.isFinite(localHour)&&localHour>=0&&localHour<24)byLocalHour[localHour]+=1

    const sessionId=normalizeText(row.session_id)
    if(sessionId){
      if(!sessionFirst.has(sessionId))sessionFirst.set(sessionId,row)
      sessionLast.set(sessionId,row)
      const seq=sessionPaths.get(sessionId) || []
      seq.push(normalizeText(row.path) || '/')
      sessionPaths.set(sessionId,seq)
    }

    const path=normalizeText(row.path) || '/'
    const page=perPage.get(path) || { views:0, engaged:[], scroll:[], entries:0, exits:0 }
    page.views+=1
    const engagedMs=Number(row.engaged_ms||0) || Number(row.duration_ms||0)
    if(engagedMs>0)page.engaged.push(engagedMs)
    const scroll=Number(row.max_scroll_pct||0)
    if(scroll>0)page.scroll.push(scroll)
    if(row.is_entry===true)page.entries+=1
    perPage.set(path,page)

    if(scroll>0){
      if(scroll<25)scrollBuckets['0–25%']+=1
      else if(scroll<50)scrollBuckets['25–50%']+=1
      else if(scroll<75)scrollBuckets['50–75%']+=1
      else scrollBuckets['75–100%']+=1
    }
    if(engagedMs>0){
      const seconds=engagedMs/1000
      if(seconds<10)timeBuckets['Under 10s']+=1
      else if(seconds<30)timeBuckets['10–30s']+=1
      else if(seconds<120)timeBuckets['30s–2m']+=1
      else if(seconds<300)timeBuckets['2–5m']+=1
      else timeBuckets['Over 5m']+=1
    }
    const ttfb=Number(row.ttfb_ms||0); if(ttfb>0)speedTtfb.push(ttfb)
    const fcp=Number(row.fcp_ms||0); if(fcp>0)speedFcp.push(fcp)
    const load=Number(row.load_ms||0); if(load>0)speedLoad.push(load)
  }

  // Sessions that ended on a page — the exits.
  for(const [,row] of sessionLast){
    const path=normalizeText(row.path) || '/'
    const page=perPage.get(path)
    if(page)page.exits+=1
  }

  // ── Conversions: sessions that produced a real booking ───────────────────
  const bookingSessions=new Set<string>()
  const bookingVisitors=new Set<string>()
  const metaOf=(booking:Json)=>normalizeJsonRecord(booking.metadata)
  const isTrashed=(booking:Json)=>Boolean(normalizeJsonRecord(metaOf(booking).trash).archived_at)
  const isLive=(booking:Json)=>!['cancelled','refunded'].includes(normalizeText(booking.status)) && !isTrashed(booking)
  const hasAnalytics=(booking:Json)=>Object.keys(normalizeJsonRecord(metaOf(booking).analytics)).length>0
  // An online booking is one whose "Booked By" says Direct, wherever it was made (a site form or
  // keyed into SkyBook). Nothing else counts, so the tile matches what staff mark as direct.
  const isDirectBooking=(booking:Json)=>{
    const meta=metaOf(booking)
    return normalizeText(meta.booked_by ?? booking.booked_by).toLowerCase()==='direct'
  }
  // A site-form booking is one the guest sent from a form on the site. New ones say so in
  // metadata.origin. Older ones are told apart by what only a site form leaves behind: the visitor's
  // analytics ids, the page it was sent from, or no sign of having been keyed in by staff. These are
  // the bookings that can be traced to a visit, so conversions and revenue are worked out from them.
  const isSiteFormBooking=(booking:Json)=>{
    const meta=metaOf(booking)
    const origin=normalizeText(meta.origin)
    if(origin)return origin==='website'
    if(meta.cruise_liner)return false
    if(hasAnalytics(booking)||normalizeText(meta.source_page))return true
    return !meta.admin_created && normalizeText(meta.created_via)!=='skybook_admin' && normalizeText(booking.source)!=='admin'
  }
  const isSkybookBooking=(booking:Json)=>!isSiteFormBooking(booking)
  // Every direct booking in the window, cancelled ones included, so the list misses none.
  const websiteBookings=bookings.filter((booking:Json)=>!isTrashed(booking) && isDirectBooking(booking))
  const webBookings=websiteBookings.filter(isLive)
  // Only site-form bookings carrying the visitor's ids can be traced back to a visit and a source.
  const trackedBookings=bookings.filter((booking:Json)=>isLive(booking) && isSiteFormBooking(booking) && hasAnalytics(booking))

  // ── Where visitors came from, by platform ────────────────────────────────
  const sourceOfVisit=(row:Json)=>visitSource({ referrer_host:row.referrer_host, utm_source:row.utm_source, utm_medium:row.utm_medium, utm_campaign:row.utm_campaign, query:row.query_string, in_app:row.in_app },brandCode)
  // A session is credited to the page it started on.
  const sessionOrigins=(list:Json[])=>{
    const origins=new Map<string,Json>()
    for(const row of list){
      const sessionId=normalizeText(row.session_id)
      if(!sessionId)continue
      const current=origins.get(sessionId)
      const earlier=String(row.created_at||'')<String(current?.created_at||'')
      if(!current || (row.is_entry===true&&current.is_entry!==true) || (Boolean(row.is_entry)===Boolean(current.is_entry)&&earlier))origins.set(sessionId,row)
    }
    return origins
  }
  const origins=sessionOrigins(rows)
  const prevOrigins=sessionOrigins(prevRows)
  const sessionsWith=(test:(type:string)=>boolean)=>new Set(events.filter((row:Json)=>test(normalizeText(row.event_type))).map((row:Json)=>normalizeText(row.session_id)).filter(Boolean))
  const contactSessions=sessionsWith(type=>type.startsWith('contact_'))
  const whatsappSessions=sessionsWith(type=>type==='contact_whatsapp')

  // A website booking is credited to the guest's last visit from a known source before they booked —
  // so a TikTok click followed by a direct return still counts for TikTok — else their first visit.
  const bookingVisitorIds=[...new Set(bookings.filter((booking:Json)=>!isTrashed(booking) && hasAnalytics(booking)).map((booking:Json)=>normalizeText(normalizeJsonRecord(metaOf(booking).analytics).visitor_id)).filter(Boolean))]
  const visitorEntries=bookingVisitorIds.length
    ? await selectAllRows<Json>(()=>adminClient.from('site_visits')
        .select('visitor_id,created_at,referrer_host,utm_source,utm_medium,utm_campaign,query_string,in_app')
        .eq('brand_code',brandCode).eq('is_entry',true).in('visitor_id',bookingVisitorIds)
        .order('created_at',{ascending:true}).order('id',{ascending:true}),20000)
    : []
  const touchSource=(touch:Json)=>visitSource({ referrer_host:touch.referrer_host, utm_source:touch.utm_source, utm_medium:touch.utm_medium, utm_campaign:touch.utm_campaign, in_app:touch.in_app, click_id:touch.click_id },brandCode)
  const bookingSource=(booking:Json):VisitSource=>{
    const analytics=normalizeJsonRecord(metaOf(booking).analytics)
    const visitorId=normalizeText(analytics.visitor_id)
    const bookedAt=Date.parse(String(booking.created_at||'')) || Date.now()
    const visits=visitorEntries
      .filter((visit:Json)=>normalizeText(visit.visitor_id)===visitorId && (Date.parse(String(visit.created_at||''))||0)<=bookedAt+60000)
      .map(sourceOfVisit)
    const known=visits.filter(s=>s.source!=='Direct')
    if(known.length)return known[known.length-1]
    const touched=[normalizeJsonRecord(analytics.last_touch),normalizeJsonRecord(analytics.first_touch)].map(touchSource).find(s=>s.source!=='Direct')
    return touched || visits[0] || { source:'Direct', channel:'direct', paid:false, campaign:'', medium:'' }
  }
  const creditedSources=new Map<string,VisitSource>(bookings.filter((booking:Json)=>!isTrashed(booking) && hasAnalytics(booking)).map((booking:Json)=>[String(booking.id),bookingSource(booking)]))

  type SourceTally={ source:string, channel:string, channels:Map<string,number>, sessions:number, paid_sessions:number, visitors:Set<string>, contacts:number, whatsapp:number, bookings:number, revenue:number }
  const bySource=new Map<string,SourceTally>()
  const tallyFor=(s:VisitSource)=>{
    if(!bySource.has(s.source))bySource.set(s.source,{ source:s.source, channel:s.channel, channels:new Map<string,number>(), sessions:0, paid_sessions:0, visitors:new Set<string>(), contacts:0, whatsapp:0, bookings:0, revenue:0 })
    return bySource.get(s.source)!
  }
  const byChannel=new Map<string,{ sessions:number, bookings:number, revenue:number }>()
  const channelFor=(channel:string)=>{ if(!byChannel.has(channel))byChannel.set(channel,{ sessions:0, bookings:0, revenue:0 }); return byChannel.get(channel)! }
  const byCampaign=new Map<string,{ campaign:string, source:string, medium:string, sessions:number, contacts:number, bookings:number, revenue:number }>()
  const campaignFor=(s:VisitSource)=>{
    const key=`${s.campaign}|${s.source}`
    if(!byCampaign.has(key))byCampaign.set(key,{ campaign:s.campaign, source:s.source, medium:s.medium, sessions:0, contacts:0, bookings:0, revenue:0 })
    return byCampaign.get(key)!
  }
  const SOCIAL_PLATFORMS=['TikTok','Instagram','Facebook']
  const socialByDay=new Map<string,Record<string,number>>()
  const social={ sessions:0, contacts:0, whatsapp:0, bookings:0, revenue:0 }
  for(const [sessionId,row] of origins){
    const s=sourceOfVisit(row)
    const t=tallyFor(s)
    t.sessions+=1
    t.channels.set(s.channel,(t.channels.get(s.channel)||0)+1)
    if(s.paid)t.paid_sessions+=1
    if(normalizeText(row.visitor_id))t.visitors.add(normalizeText(row.visitor_id))
    if(contactSessions.has(sessionId))t.contacts+=1
    if(whatsappSessions.has(sessionId))t.whatsapp+=1
    channelFor(s.channel).sessions+=1
    if(s.campaign){ const c=campaignFor(s); c.sessions+=1; if(contactSessions.has(sessionId))c.contacts+=1 }
    if(['social','paid_social'].includes(s.channel)){
      social.sessions+=1
      if(contactSessions.has(sessionId))social.contacts+=1
      if(whatsappSessions.has(sessionId))social.whatsapp+=1
    }
    const created=new Date(String(row.created_at||''))
    const day=Number.isNaN(created.getTime()) ? '' : created.toISOString().slice(0,10)
    if(day&&SOCIAL_PLATFORMS.includes(s.source)){
      const counts=socialByDay.get(day) || Object.fromEntries(SOCIAL_PLATFORMS.map(p=>[p,0]))
      counts[s.source]+=1
      socialByDay.set(day,counts)
    }
  }
  for(const booking of trackedBookings){
    const s=creditedSources.get(String(booking.id))!
    const amount=Number(booking.total_amount||0)
    const t=tallyFor(s); t.bookings+=1; t.revenue+=amount
    const ch=channelFor(s.channel); ch.bookings+=1; ch.revenue+=amount
    if(s.campaign){ const c=campaignFor(s); c.bookings+=1; c.revenue+=amount }
    if(['social','paid_social'].includes(s.channel)){ social.bookings+=1; social.revenue+=amount }
  }
  const platformSessions=(list:Map<string,Json>)=>{
    const counts=Object.fromEntries(SOCIAL_PLATFORMS.map(p=>[p,0])) as Record<string,number>
    for(const [,row] of list){ const s=sourceOfVisit(row); if(SOCIAL_PLATFORMS.includes(s.source))counts[s.source]+=1 }
    return counts
  }
  // Every day of the window, so the per-platform charts share one axis.
  const socialDaily:Json[]=[]
  for(let day=new Date(fromDate.slice(0,10)+'T00:00:00Z');day.getTime()<=toMs&&socialDaily.length<400;day=new Date(day.getTime()+86400000)){
    const key=day.toISOString().slice(0,10)
    socialDaily.push({ date:key, ...(socialByDay.get(key) || Object.fromEntries(SOCIAL_PLATFORMS.map(p=>[p,0]))) })
  }
  const money2=(value:number)=>Number(value.toFixed(2))
  const sourceRows=[...bySource.values()].map(t=>({
    // A source's channel is the one most of its sessions came through (Google is mostly ads, not search).
    label:t.source, channel:[...t.channels].sort((a,b)=>b[1]-a[1])[0]?.[0] || t.channel, count:t.sessions, paid_sessions:t.paid_sessions, visitors:t.visitors.size,
    contacts:t.contacts, whatsapp:t.whatsapp, bookings:t.bookings, revenue:money2(t.revenue),
    conversion:t.sessions ? Number(((t.bookings/t.sessions)*100).toFixed(2)) : 0
  })).sort((a,b)=>b.count-a.count||b.revenue-a.revenue)

  // Bookings taken by staff: where the guest said they heard about the business.
  const deskBookings=bookings.filter((booking:Json)=>isLive(booking) && !isSiteFormBooking(booking))
  const heard=new Map<string,{ count:number, revenue:number }>()
  for(const booking of deskBookings){
    const key=normalizeText(metaOf(booking).heard_about)
    if(!key)continue
    const entry=heard.get(key) || { count:0, revenue:0 }
    entry.count+=1; entry.revenue+=Number(booking.total_amount||0)
    heard.set(key,entry)
  }

  const revenueBy=(key:'channel'|'source'|'campaign'|'country'|'device')=>{
    const map=new Map<string,{bookings:number,revenue:number}>()
    for(const booking of trackedBookings){
      const analytics=normalizeJsonRecord(metaOf(booking).analytics)
      const credited=creditedSources.get(String(booking.id))!
      let label='Unknown'
      if(key==='channel')label=credited.channel
      if(key==='source')label=credited.source
      if(key==='campaign')label=credited.campaign||'None'
      if(key==='country')label=normalizeText(analytics.country)||'Unknown'
      if(key==='device')label=normalizeText(analytics.device_type)||'Unknown'
      const entry=map.get(label) || { bookings:0, revenue:0 }
      entry.bookings+=1
      entry.revenue+=Number(booking.total_amount||0)
      map.set(label,entry)
    }
    return [...map.entries()]
      .map(([label,v])=>({ label, count:v.bookings, revenue:Number(v.revenue.toFixed(2)) }))
      .sort((a,b)=>b.revenue-a.revenue)
      .slice(0,15)
  }
  let attributedBookings=0
  let attributedRevenue=0
  for(const booking of trackedBookings){
    const analytics=normalizeJsonRecord(metaOf(booking).analytics)
    const sessionId=normalizeText(analytics.session_id)
    const visitorId=normalizeText(analytics.visitor_id)
    if(sessionId){ bookingSessions.add(sessionId); attributedBookings+=1; attributedRevenue+=Number(booking.total_amount||0) }
    if(visitorId)bookingVisitors.add(visitorId)
  }

  // Every booking that came through the website, newest first, for the Website bookings tab.
  const websiteBookingList=[...websiteBookings]
    .sort((a:Json,b:Json)=>String(b.created_at||'').localeCompare(String(a.created_at||'')))
    .map((booking:Json)=>{
      const meta=metaOf(booking)
      const analytics=normalizeJsonRecord(meta.analytics)
      const snapshot=normalizeJsonRecord(meta.customer_snapshot)
      const customer=normalizeJsonRecord(booking.customers)
      const credited=creditedSources.get(String(booking.id))
      return {
        id:String(booking.id||''),
        reference:normalizeText(booking.reference),
        created_at:String(booking.created_at||''),
        status:normalizeText(booking.status),
        payment_status:normalizeText(booking.payment_status),
        guest:normalizeText(customer.full_name) || normalizeText(snapshot.full_name),
        email:normalizeText(customer.email) || normalizeText(snapshot.email),
        phone:normalizeText(customer.phone) || normalizeText(snapshot.phone),
        tour:normalizeText(normalizeJsonRecord(booking.services).name) || normalizeText(meta.display_name),
        tour_date:normalizeText(booking.confirmed_date) || normalizeText(booking.preferred_date),
        guests:Number(booking.quantity||0),
        total:Number(Number(booking.total_amount||0).toFixed(2)),
        currency:normalizeText(booking.currency_code) || 'NAD',
        form:isSkybookBooking(booking) ? 'skybook' : normalizeText(meta.created_via)==='sal' ? 'website_chatbot' : (normalizeText(meta.source) || normalizeText(booking.source)),
        page:normalizeText(meta.source_page),
        tracked:Object.keys(analytics).length>0,
        came_from:credited?.source || '',
        channel:credited?.channel || '',
        campaign:credited?.campaign || '',
        device:normalizeText(analytics.device_type),
        country:normalizeText(analytics.country)
      }
    })

  const pageViews=totals.page_views
  // Every day of the window, so a quiet day shows as zero instead of the line skipping over it.
  const timeline:{ date:string, views:number, visitors:number, sessions:number, new_visitors:number }[]=[]
  for(let day=new Date(fromDate.slice(0,10)+'T00:00:00Z');day.getTime()<=toMs&&timeline.length<400;day=new Date(day.getTime()+86400000)){
    const date=day.toISOString().slice(0,10)
    const bucket=byDay.get(date)
    timeline.push({ date, views:bucket?.views||0, visitors:bucket?.visitors.size||0, sessions:bucket?.sessions.size||0, new_visitors:bucket?.newVisitors||0 })
  }

  const pageTable=[...perPage.entries()].map(([path,p])=>({
    label:path,
    count:p.views,
    entries:p.entries,
    exits:p.exits,
    avg_seconds:p.engaged.length ? Math.round(avgOf(p.engaged)/1000) : 0,
    avg_scroll:p.scroll.length ? avgOf(p.scroll) : 0,
    exit_rate:p.views ? Number(((p.exits/p.views)*100).toFixed(1)) : 0
  })).sort((a,b)=>b.count-a.count).slice(0,40)

  const journeys=new Map<string,number>()
  for(const [,seq] of sessionPaths){
    if(seq.length<2)continue
    const trail=seq.slice(0,4).join(' → ')
    journeys.set(trail,(journeys.get(trail)||0)+1)
  }

  const bucketRows=(obj:Record<string,number>)=>Object.entries(obj).map(([label,count])=>({ label, count }))

  return {
    range:{ from:fromDate, to:toDate, brand_code:brandCode,
      previous_from:prevFrom, previous_to:prevTo },
    totals:{
      ...totals,
      conversions:attributedBookings,
      conversion_rate:totals.sessions ? Number(((bookingSessions.size/totals.sessions)*100).toFixed(2)) : 0,
      attributed_revenue:Number(attributedRevenue.toFixed(2)),
      revenue_per_session:totals.sessions ? Number((attributedRevenue/totals.sessions).toFixed(2)) : 0,
      total_bookings:bookings.filter(isLive).length,
      website_bookings:webBookings.length,
      website_bookings_tracked:trackedBookings.length,
      website_bookings_all:websiteBookings.length,
      website_revenue:Number(webBookings.reduce((sum:number,booking:Json)=>sum+Number(booking.total_amount||0),0).toFixed(2)),
      currency:normalizeText((bookings[0] as Json)?.currency_code) || 'NAD'
    },
    previous_totals:prevTotals,
    deltas:{
      page_views:pctChange(totals.page_views,prevTotals.page_views),
      visitors:pctChange(totals.visitors,prevTotals.visitors),
      sessions:pctChange(totals.sessions,prevTotals.sessions),
      bounce_rate:Number((totals.bounce_rate-prevTotals.bounce_rate).toFixed(1)),
      avg_duration_seconds:pctChange(totals.avg_duration_seconds,prevTotals.avg_duration_seconds)
    },
    website_booking_list:websiteBookingList,
    timeline,
    by_hour:byHour.map((count,hour)=>({ label:String(hour).padStart(2,'0')+':00', count })),
    by_local_hour:byLocalHour.map((count,hour)=>({ label:String(hour).padStart(2,'0')+':00', count })),
    by_weekday:['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map((label,index)=>({ label, count:byWeekday[index] })),
    heatmap:{ days:['Sun','Mon','Tue','Wed','Thu','Fri','Sat'], matrix:heat },
    visitor_split:[{ label:'New visitors', count:totals.new_visitors },{ label:'Returning visitors', count:Math.max(0,totals.visitors-totals.new_visitors) }],
    page_table:pageTable,
    top_pages:tallyBy(rows,'path',20),
    top_titles:tallyBy(rows,'page_title',15),
    landing_pages:tallyBy(rows.filter((row:Json)=>row.is_entry===true),'path',15),
    exit_pages:pageTable.slice().sort((a,b)=>b.exits-a.exits).slice(0,15).map(p=>({ label:p.label, count:p.exits })),
    journeys:[...journeys.entries()].map(([label,count])=>({ label, count })).sort((a,b)=>b.count-a.count).slice(0,15),
    referrers:tallyBy(rows,'referrer_host',20),
    // Sessions by how they arrived (channel) and by platform (source), with what they led to.
    channels:[...byChannel.entries()].map(([label,c])=>({ label, count:c.sessions, bookings:c.bookings, revenue:money2(c.revenue) })).sort((a,b)=>b.count-a.count),
    sources:sourceRows.slice(0,30),
    campaigns:[...byCampaign.values()].map(c=>({ label:c.campaign, source:c.source, medium:c.medium, count:c.sessions, contacts:c.contacts, bookings:c.bookings, revenue:money2(c.revenue) }))
      .sort((a,b)=>b.count-a.count||b.revenue-a.revenue).slice(0,30),
    social:{
      platforms:SOCIAL_PLATFORMS,
      sessions:platformSessions(origins),
      previous_sessions:platformSessions(prevOrigins),
      daily:socialDaily,
      total_sessions:social.sessions, contacts:social.contacts, whatsapp:social.whatsapp,
      bookings:social.bookings, revenue:money2(social.revenue)
    },
    heard_about:{
      rows:[...heard.entries()].map(([label,v])=>({ label, count:v.count, revenue:money2(v.revenue) })).sort((a,b)=>b.count-a.count),
      asked:[...heard.values()].reduce((n,v)=>n+v.count,0),
      desk_bookings:deskBookings.length
    },
    countries:tallyBy(rows,'country',20),
    timezones:tallyBy(rows,'timezone',15),
    languages:tallyBy(rows,'language',15),
    devices:tallyBy(rows,'device_type',10),
    orientations:tallyBy(rows,'orientation',5),
    browsers:tallyBy(rows,'browser',15),
    browser_versions:tallyBy(rows,'browser_version',15),
    operating_systems:tallyBy(rows,'os',15),
    os_versions:tallyBy(rows,'os_version',15),
    connections:tallyBy(rows,'connection_type',10),
    screen_sizes:tallyBy(rows.map((row:Json)=>({ size:`${row.screen_width}×${row.screen_height}` })),'size',15),
    viewport_sizes:tallyBy(rows.map((row:Json)=>({ size:`${row.viewport_width}×${row.viewport_height}` })),'size',15),
    cpu_cores:tallyBy(rows.map((row:Json)=>({ v:String(row.cpu_cores||'Unknown') })),'v',10),
    device_memory:tallyBy(rows.map((row:Json)=>({ v:String(row.device_memory_gb||'Unknown') })),'v',10),
    preferences:[
      { label:'Prefers dark mode', count:rows.filter((row:Json)=>row.prefers_dark===true).length },
      { label:'Prefers light mode', count:rows.filter((row:Json)=>row.prefers_dark!==true).length },
      { label:'Reduced motion', count:rows.filter((row:Json)=>row.prefers_reduced_motion===true).length },
      { label:'Touch screen', count:rows.filter((row:Json)=>row.is_touch===true).length }
    ],
    utm_sources:tallyBy(rows,'utm_source',15),
    utm_campaigns:tallyBy(rows,'utm_campaign',15),
    utm_mediums:tallyBy(rows,'utm_medium',10),
    engagement_time:bucketRows(timeBuckets),
    scroll_depth:bucketRows(scrollBuckets),
    speed:{
      ttfb_avg:avgOf(speedTtfb), ttfb_median:medianOf(speedTtfb),
      fcp_avg:avgOf(speedFcp), fcp_median:medianOf(speedFcp),
      load_avg:avgOf(speedLoad), load_median:medianOf(speedLoad),
      samples:speedLoad.length
    },
    slowest_pages:[...perPage.entries()].map(([path])=>path)
      .map(path=>{
        const pageRows=rows.filter((row:Json)=>normalizeText(row.path)===path && Number(row.load_ms||0)>0)
        return { label:path, count:medianOf(pageRows.map((row:Json)=>Number(row.load_ms||0))) }
      })
      .filter(item=>item.count>0).sort((a,b)=>b.count-a.count).slice(0,12),
    events:tallyBy(events,'event_type',12),
    event_labels:tallyBy(events,'label',20),
    outbound:tallyBy(events.filter((row:Json)=>normalizeText(row.event_type)==='outbound'),'label',15),
    contact_clicks:tallyBy(events.filter((row:Json)=>normalizeText(row.event_type).startsWith('contact_')),'event_type',10),
    revenue_by_channel:revenueBy('channel'),
    revenue_by_source:revenueBy('source'),
    revenue_by_campaign:revenueBy('campaign'),
    revenue_by_country:revenueBy('country'),
    revenue_by_device:revenueBy('device'),
    diagnostics:{
      visits_table_missing:visitsTableMissing,
      visits_probe_error:probeCode
    },
    sample_size:rows.length,
    event_sample_size:events.length,
    booking_sample_size:bookings.length,
    attributed_booking_count:attributedBookings
  }
}

// ── Guest review helpers ────────────────────────────────────────────────────
const submitGuestReview=async(payload:Json)=>{
  const guestName=String(payload.guest_name||'').trim()
  const reviewText=String(payload.review_text||'').trim()
  const rating=Number(payload.rating)
  if(!guestName)throw new Error('Please provide your name.')
  if(!reviewText)throw new Error('Please write your review.')
  if(!rating||rating<1||rating>5)throw new Error('Please select a rating between 1 and 5.')
  const {data,error}=await adminClient.from('guest_reviews').insert({
    brand_code:normalizeText(payload.brand_code)||'true-travel',
    guest_name:guestName.slice(0,100),
    guest_country:String(payload.guest_country||'').trim().slice(0,100),
    guest_country_code:normalizeText(payload.guest_country_code).slice(0,10),
    service_name:String(payload.service_name||'').trim().slice(0,200),
    rating,
    review_text:reviewText.slice(0,2000),
    booking_reference:normalizeText(payload.booking_reference).slice(0,50)
  }).select().single()
  if(error)throw new Error(error.message)
  return {review:data,message:'Thank you for your review! It will appear on site after moderation.'}
}

const getApprovedReviews=async(brandCode:string)=>{
  let query=adminClient.from('guest_reviews').select('id,guest_name,guest_country,guest_country_code,service_name,rating,review_text,created_at').eq('status','approved').order('created_at',{ascending:false}).limit(50)
  if(brandCode)query=query.eq('brand_code',brandCode)
  const {data,error}=await query
  if(error)throw new Error(error.message)
  return data||[]
}

const listAdminReviews=async(status?:string)=>{
  let query=adminClient.from('guest_reviews').select('*').order('created_at',{ascending:false})
  if(status&&['pending','approved','rejected'].includes(status))query=query.eq('status',status)
  const {data,error}=await query
  if(error)throw new Error(error.message)
  return data||[]
}

const updateReviewStatus=async(reviewId:string,payload:Json)=>{
  const status=normalizeText(payload.status)
  if(!['approved','rejected','pending'].includes(status))throw new Error('Invalid review status.')
  const {data,error}=await adminClient.from('guest_reviews').update({status}).eq('id',reviewId).select().single()
  if(error)throw new Error(error.message)
  return {review:data}
}

Deno.serve(async request=>{
  if(request.method==='OPTIONS')return new Response('ok',{headers:corsHeaders})
  try{
    const parts=routeParts(request)
    const [resource,id,subresource]=parts
    const requestBody=['POST','PATCH','PUT'].includes(request.method) ? await readBody(request) : {}
    const brandCode=getRequestBrandCode(request,requestBody)

    if(request.method==='GET'&&resource==='services'&&!id){
      return json(200,{services:await fetchServices({brandCode})})
    }

    if(request.method==='GET'&&resource==='services'&&id){
      return json(200,{service:await getServiceBySlug(id,false,brandCode)})
    }

    if(request.method==='GET'&&resource==='booking-fields'&&!id){
      return json(200,{fields:await getBookingFormFields(brandCode,{publicOnly:true})})
    }

    if(request.method==='GET'&&resource==='discount-codes'&&id){
      const ip=normalizeText(request.headers.get('x-forwarded-for')).split(',')[0]||'unknown'
      if(previewRateLimited(ip))return json(429,{valid:false,error:'rate_limited'})
      return json(200,await previewDiscountCode(id,brandCode))
    }

    // Public analytics beacon. No auth: it only ever writes anonymous
    // aggregate rows, and answers 200 regardless so a tracking failure can
    // never surface as an error on a guest's page.
    // A retired brand's site (True Travel) is no longer tracked in SkyBook: its beacons get the same
    // quiet 200 and are not stored.
    if(request.method==='POST'&&resource==='analytics'&&['collect','event'].includes(id)&&isRetiredBrand(brandCode)){
      return json(200,{ ok:true })
    }
    if(request.method==='POST'&&resource==='analytics'&&id==='collect'){
      return json(200,await recordSiteVisit(requestBody,brandCode).catch(()=>({ ok:false })))
    }
    if(request.method==='POST'&&resource==='analytics'&&id==='event'){
      return json(200,await recordSiteEvent(requestBody,brandCode).catch(()=>({ ok:false })))
    }
    if(request.method==='POST'&&resource==='analytics'&&id==='engagement'){
      return json(200,await recordSiteVisitEngagement(requestBody).catch(()=>({ ok:false })))
    }

    if(request.method==='POST'&&resource==='bookings'&&!id){
      return json(201,{booking:await createBooking(requestBody,{brandCode})})
    }

    if(request.method==='POST'&&resource==='bookings'&&id==='lookup'){
      return json(200,await lookupBooking(requestBody))
    }

    if(request.method==='POST'&&resource==='memories'&&id==='lookup'){
      return json(200,await listTourMemories(requestBody,brandCode))
    }

    if(request.method==='POST'&&resource==='reviews'&&!id){
      return json(201,await submitGuestReview(requestBody))
    }

    if(request.method==='GET'&&resource==='reviews'&&!id){
      return json(200,{reviews:await getApprovedReviews(brandCode)})
    }

    if(resource==='portal' && request.method==='POST' && id==='session' && subresource==='resolve'){
      return json(200,await resolvePortalSessionContext(normalizeText(requestBody.token)))
    }

    if(resource==='portal' && request.method==='POST' && id==='session' && subresource==='request'){
      return json(201,await createPortalSelfServiceRequest(normalizeText(requestBody.token),requestBody))
    }

    if(resource==='admin' && request.method==='POST' && id==='login'){
      return json(200,await loginAdminWithUsername(requestBody))
    }

    if(resource==='admin'){
      const { user, profile }=await getAuthenticatedAdmin(request)
      const adminProfile=profile as unknown as Json

      if(request.method==='GET'&&id==='bootstrap'){
        return json(200,await fetchAdminBootstrap(user as unknown as Json,profile as unknown as Json))
      }

      // Who is signed in — the support bubble shows it as "Logged by".
      if(request.method==='GET'&&id==='me'){
        return json(200,{
          user:{ id:user.id, email:/@skybook\.local$/i.test(String(user.email||'')) ? '' : String(user.email||'') },
          profile:{ full_name:adminProfile.full_name||'', username:adminProfile.username||'', role:adminProfile.role||'' }
        })
      }

      // Any signed-in staff member can log a ticket; it is emailed to Aero Digital support.
      if(request.method==='POST'&&id==='support-tickets'&&!subresource){
        return json(201,await createSupportTicket({ adminClient, user:user as unknown as Json, profile:adminProfile, body:requestBody as Json }))
      }

      if(request.method==='GET'&&id==='search'){
        const bootstrap=await fetchAdminBootstrap(user as unknown as Json,profile as unknown as Json)
        return json(200,{
          results:searchAdminEntities({
            query:normalizeText(new URL(request.url).searchParams.get('q')),
            bookings:(bootstrap.bookings as Json[]) || [],
            customers:(bootstrap.customers as Json[]) || [],
            invoices:(bootstrap.invoices as Json[]) || [],
            officeInvoices:(bootstrap.office_invoices as Json[]) || [],
            operators:(bootstrap.operators as Json[]) || []
          })
        })
      }

      if(request.method==='POST'&&id==='jobs'&&subresource==='run'){
        requireSkybookPermission(adminProfile,'health')
        return json(200,{ success:true, processed_jobs:await processDueSystemJobs() })
      }

      if(request.method==='POST'&&id==='jobs'&&subresource && parts[3]==='retry'){
        requireSkybookPermission(adminProfile,'health')
        await updateSystemJob(subresource,{ status:'queued', run_at:nowIso(), last_error:null, completed_at:null })
        return json(200,{ success:true })
      }

      if(request.method==='POST'&&id==='jobs'&&subresource && parts[3]==='cancel'){
        requireSkybookPermission(adminProfile,'health')
        await updateSystemJob(subresource,{ status:'cancelled', completed_at:nowIso() })
        return json(200,{ success:true })
      }

      if(request.method==='PATCH'&&id==='health-events'&&subresource){
        requireSkybookPermission(adminProfile,'health')
        const nextStatus=normalizeText(requestBody.status) || 'resolved'
        const { data,error }=await adminClient.from('system_health_events').update({
          status:nextStatus,
          resolved_at:['resolved','ignored'].includes(nextStatus) ? nowIso() : null,
          resolved_by:safeUuid(user.id)
        }).eq('id',subresource).select().single()
        if(error)throw error
        return json(200,{ success:true, health_event:data })
      }

      if(request.method==='GET'&&id==='analytics'){
        requireSkybookPermission(adminProfile,'reports')
        const params=new URL(request.url).searchParams
        const requestedBrand=normalizeText(params.get('brand')) || brandCode || DEFAULT_BOOKING_BRAND
        const to=normalizeText(params.get('to')) || nowIso()
        const from=normalizeText(params.get('from'))
          || new Date(Date.now()-30*24*3600*1000).toISOString()
        return json(200,await buildSiteAnalytics(requestedBrand,from,to))
      }

      if(request.method==='POST'&&id==='bookings'&&!subresource){
        requireSkybookPermission(adminProfile,'bookings')
        return json(201,{booking:await createBooking(requestBody,{isAdmin:true,userId:user.id,brandCode})})
      }

      if(request.method==='PATCH'&&id==='bookings'&&subresource){
        requireSkybookPermission(adminProfile,'bookings')
        return json(200,await updateBooking(subresource,requestBody,user.id))
      }

      if(request.method==='POST'&&id==='bookings'&&parts[3]==='duplicate'){
        requireSkybookPermission(adminProfile,'bookings')
        return json(201,await duplicateBooking(subresource,requestBody,user.id))
      }

      if(request.method==='POST'&&id==='bookings'&&parts[3]==='reschedule'){
        requireSkybookPermission(adminProfile,'bookings')
        return json(200,await rescheduleBooking(subresource,requestBody,user.id))
      }

      if(request.method==='POST'&&id==='bookings'&&['payment-link','payment-request'].includes(parts[3])){
        requireSkybookPermission(adminProfile,'bookings')
        return json(200,await generateBookingPaymentLink(subresource,requestBody,user.id))
      }

      if(request.method==='POST'&&id==='bookings'&&parts[3]==='payments'){
        requireSkybookPermission(adminProfile,'payments')
        return json(201,await createManualBookingPayment(subresource,requestBody,user.id))
      }

      if(request.method==='POST'&&id==='bookings'&&parts[3]==='client-invoice'){
        requireSkybookPermission(adminProfile,'finance')
        return json(201,await issueClientInvoice(subresource,user.id))
      }

      if(request.method==='POST'&&id==='bookings'&&parts[3]==='discount'){
        requireSkybookPermission(adminProfile,'bookings')
        return json(201,await upsertManualBookingDiscount(subresource,requestBody,user.id))
      }

      if(request.method==='POST'&&id==='bookings'&&parts[3]==='trash'){
        requireSkybookPermission(adminProfile,'bookings')
        return json(200,await archiveBooking(subresource,requestBody,user.id))
      }

      if(request.method==='POST'&&id==='bookings'&&parts[3]==='restore'){
        requireSkybookPermission(adminProfile,'bookings')
        return json(200,await restoreBooking(subresource,user.id))
      }

      if(request.method==='POST'&&id==='bookings'&&parts[3]==='documents'){
        requireSkybookPermission(adminProfile,'bookings')
        return json(201,await logBookingDocument({...requestBody,booking_id:subresource},user.id))
      }

      if(request.method==='POST'&&id==='bookings'&&parts[3]==='portal-access'){
        requireSkybookPermission(adminProfile,'bookings')
        return json(201,await createPortalAccessSession(subresource,user.id,request))
      }

      if(request.method==='POST'&&id==='bookings'&&parts[3]==='portal-requests'){
        requireSkybookPermission(adminProfile,'bookings')
        return json(201,await createPortalRequest({...requestBody,booking_id:subresource},user.id))
      }

      if(request.method==='POST'&&id==='memories'){
        requireSkybookPermission(adminProfile,'bookings')
        return json(201,await createTourMemoryUpload(requestBody,user.id))
      }

      if(request.method==='GET'&&id==='document-versions'&&subresource&&parts[3]==='signed-url'){
        requireSkybookPermission(adminProfile,'bookings')
        return json(200,await getDocumentVersionSignedUrl(subresource))
      }

      if(request.method==='POST'&&id==='bookings'&&parts[3]==='resend'){
        requireSkybookPermission(adminProfile,'bookings')
        return json(200,await resendBookingEmail(subresource,user.id))
      }

      if(request.method==='POST'&&id==='bookings'&&parts[3]==='email'){
        requireSkybookPermission(adminProfile,'emails')
        return json(200,await sendBookingCustomEmail(subresource,requestBody,user.id))
      }

      if(request.method==='POST'&&id==='services'){
        requireSkybookPermission(adminProfile,'services')
        return json(201,await upsertService(requestBody))
      }

      if(request.method==='PATCH'&&id==='services'&&subresource){
        requireSkybookPermission(adminProfile,'services')
        return json(200,await upsertService({...requestBody,id:subresource}))
      }

      if(request.method==='DELETE'&&id==='services'&&subresource){
        requireSkybookPermission(adminProfile,'services')
        const { error }=await adminClient.from('services').delete().eq('id',subresource)
        if(error)throw new Error(error.message)
        return json(200,{deleted:true,id:subresource})
      }

      if(request.method==='POST'&&id==='service-schedules'){
        requireSkybookPermission(adminProfile,'engine')
        return json(201,await upsertEngineRow('service_operating_windows',requestBody,[
          'service_id','day_of_week','start_time','end_time','slot_label','cutoff_hours','max_party_size','is_active'
        ]))
      }

      if(request.method==='PATCH'&&id==='service-schedules'&&subresource){
        requireSkybookPermission(adminProfile,'engine')
        return json(200,await upsertEngineRow('service_operating_windows',{...requestBody,id:subresource},[
          'id','service_id','day_of_week','start_time','end_time','slot_label','cutoff_hours','max_party_size','is_active'
        ]))
      }

      if(request.method==='POST'&&id==='date-rules'){
        requireSkybookPermission(adminProfile,'engine')
        return json(201,await upsertEngineRow('service_date_rules',requestBody,[
          'service_id','rule_type','rule_value','is_active'
        ]))
      }

      if(request.method==='PATCH'&&id==='date-rules'&&subresource){
        requireSkybookPermission(adminProfile,'engine')
        return json(200,await upsertEngineRow('service_date_rules',{...requestBody,id:subresource},[
          'id','service_id','rule_type','rule_value','is_active'
        ]))
      }

      if(request.method==='POST'&&id==='blackout-dates'){
        requireSkybookPermission(adminProfile,'engine')
        return json(201,await upsertEngineRow('service_blackout_dates',requestBody,[
          'service_id','starts_on','ends_on','reason','applies_to_all'
        ]))
      }

      if(request.method==='PATCH'&&id==='blackout-dates'&&subresource){
        requireSkybookPermission(adminProfile,'engine')
        return json(200,await upsertEngineRow('service_blackout_dates',{...requestBody,id:subresource},[
          'id','service_id','starts_on','ends_on','reason','applies_to_all'
        ]))
      }

      if(request.method==='POST'&&id==='coupons'){
        requireSkybookPermission(adminProfile,'engine')
        return json(201,await upsertEngineRow('coupons',requestBody,[
          'code','description','discount_type','discount_value','starts_at','ends_at','usage_limit','usage_count','is_active','metadata'
        ]))
      }

      if(request.method==='PATCH'&&id==='coupons'&&subresource){
        requireSkybookPermission(adminProfile,'engine')
        return json(200,await upsertEngineRow('coupons',{...requestBody,id:subresource},[
          'id','code','description','discount_type','discount_value','starts_at','ends_at','usage_limit','usage_count','is_active','metadata'
        ]))
      }

      if(request.method==='POST'&&id==='discount-qr'&&!subresource){
        requireSkybookPermission(adminProfile,'engine')
        return json(201,await createDiscountQr(requestBody))
      }
      if(request.method==='GET'&&id==='discount-qr'&&!subresource){
        requireSkybookPermission(adminProfile,'engine')
        return json(200,await listDiscountQr())
      }
      if(request.method==='POST'&&id==='discount-qr'&&parts[3]==='disable'){
        requireSkybookPermission(adminProfile,'engine')
        return json(200,await disableDiscountQr(subresource))
      }

      if(request.method==='POST'&&id==='vouchers'){
        requireSkybookPermission(adminProfile,'engine')
        return json(201,await upsertEngineRow('vouchers',requestBody,[
          'code','description','initial_value','remaining_value','currency_code','expires_at','is_active','metadata'
        ]))
      }

      if(request.method==='PATCH'&&id==='vouchers'&&subresource){
        requireSkybookPermission(adminProfile,'engine')
        return json(200,await upsertEngineRow('vouchers',{...requestBody,id:subresource},[
          'id','code','description','initial_value','remaining_value','currency_code','expires_at','is_active','metadata'
        ]))
      }

      if(request.method==='POST'&&id==='agents'){
        requireSkybookPermission(adminProfile,'engine')
        return json(201,await upsertEngineRow('agents',requestBody,[
          'code','company_name','contact_name','email','phone','commission_type','commission_value','is_active','metadata'
        ]))
      }

      if(request.method==='PATCH'&&id==='agents'&&subresource){
        requireSkybookPermission(adminProfile,'engine')
        return json(200,await upsertEngineRow('agents',{...requestBody,id:subresource},[
          'id','code','company_name','contact_name','email','phone','commission_type','commission_value','is_active','metadata'
        ]))
      }

      if(request.method==='POST'&&id==='operators'){
        requireSkybookPermission(adminProfile,'finance')
        return json(201,await upsertEngineRow('operators',requestBody,[
          'code','company_name','contact_name','email','phone','commission_type','commission_value','payout_terms','preferred_contact_method','services_handled','banking_details','settlement_metadata','is_active','metadata'
        ]))
      }

      if(request.method==='PATCH'&&id==='operators'&&subresource){
        requireSkybookPermission(adminProfile,'finance')
        return json(200,await upsertEngineRow('operators',{...requestBody,id:subresource},[
          'id','code','company_name','contact_name','email','phone','commission_type','commission_value','payout_terms','preferred_contact_method','services_handled','banking_details','settlement_metadata','is_active','metadata'
        ]))
      }

      if(request.method==='POST'&&id==='resources'){
        requireSkybookPermission(adminProfile,'engine')
        return json(201,await upsertEngineRow('resources',requestBody,[
          'slug','name','resource_type','capacity','is_active','metadata'
        ]))
      }

      if(request.method==='PATCH'&&id==='resources'&&subresource){
        requireSkybookPermission(adminProfile,'engine')
        return json(200,await upsertEngineRow('resources',{...requestBody,id:subresource},[
          'id','slug','name','resource_type','capacity','is_active','metadata'
        ]))
      }

      if(request.method==='POST'&&id==='webhook-endpoints'){
        requireSkybookPermission(adminProfile,'settings')
        return json(201,await upsertEngineRow('webhook_endpoints',requestBody,[
          'name','target_url','secret_key','subscribed_events','is_active'
        ]))
      }

      if(request.method==='PATCH'&&id==='webhook-endpoints'&&subresource){
        requireSkybookPermission(adminProfile,'settings')
        return json(200,await upsertEngineRow('webhook_endpoints',{...requestBody,id:subresource},[
          'id','name','target_url','secret_key','subscribed_events','is_active'
        ]))
      }

      if(request.method==='POST'&&id==='refunds'&&subresource){
        requireSkybookPermission(adminProfile,'finance')
        return json(200,await createRefund(subresource,requestBody,user.id))
      }

      if(request.method==='POST'&&id==='booking-operators'){
        requireSkybookPermission(adminProfile,'bookings')
        return json(200,await upsertBookingOperatorAssignment(requestBody,user.id))
      }

      if(request.method==='POST'&&id==='booking-agents'){
        requireSkybookPermission(adminProfile,'bookings')
        return json(200,await upsertBookingAgentAssignment(requestBody,user.id))
      }

      if(request.method==='POST'&&id==='notes'){
        requireSkybookPermission(adminProfile,'bookings')
        return json(201,await createAdminNote(requestBody,user.id))
      }

      if(request.method==='POST'&&id==='crew'&&!subresource){
        requireSkybookPermission(adminProfile,'bookings')
        return json(201,await saveCrewMember(requestBody,user.id))
      }

      if(request.method==='PATCH'&&id==='crew'&&subresource){
        requireSkybookPermission(adminProfile,'bookings')
        return json(200,await updateCrewMember(subresource,requestBody))
      }

      if(id==='crew-launches'&&((request.method==='POST'&&!subresource)||(request.method==='DELETE'&&subresource))){
        if(!hasSkybookPermission(adminProfile,'bookings')&&!hasSkybookPermission(adminProfile,'reports'))throw new Error('You do not have access to book launches.')
        return request.method==='POST'
          ? json(201,await saveCrewLaunch(requestBody,user.id))
          : json(200,await deleteCrewLaunch(subresource))
      }

      if(request.method==='POST'&&id==='duty-assignments'&&!subresource){
        requireSkybookPermission(adminProfile,'bookings')
        return json(201,await upsertDutyAssignment(requestBody,user.id))
      }

      if(request.method==='DELETE'&&id==='duty-assignments'&&subresource){
        requireSkybookPermission(adminProfile,'bookings')
        return json(200,await deleteDutyAssignment(subresource))
      }

      if(request.method==='POST'&&id==='booking-tasks'){
        requireSkybookPermission(adminProfile,'bookings')
        return json(201,await createBookingTask(requestBody,user.id))
      }

      if(request.method==='PATCH'&&id==='booking-tasks'&&subresource){
        requireSkybookPermission(adminProfile,'bookings')
        return json(200,await updateBookingTask(subresource,requestBody,user.id))
      }

      if(request.method==='POST'&&id==='office-invoices'){
        requireSkybookPermission(adminProfile,'finance')
        return json(201,await createOfficeInvoice(requestBody,user.id))
      }

      if(request.method==='PATCH'&&id==='reconciliation'&&subresource){
        requireSkybookPermission(adminProfile,'reconciliation')
        return json(200,await updateReconciliationRecord(subresource,requestBody,user.id))
      }

      if(request.method==='PATCH'&&id==='settings'){
        requireSkybookPermission(adminProfile,'settings')
        await upsertBookingSetting('config',requestBody,true)
        return json(200,{success:true})
      }

      if(request.method==='PATCH'&&id==='email-templates'){
        requireSkybookPermission(adminProfile,'emails')
        await upsertBookingSetting('email_templates',requestBody,false)
        return json(200,{success:true})
      }

      if(request.method==='PATCH'&&id==='automation-rules'){
        requireSkybookPermission(adminProfile,'settings')
        await upsertBookingSetting('automation_rules',requestBody,false)
        return json(200,{success:true})
      }

      if(request.method==='PATCH'&&id==='portal-settings'){
        requireSkybookPermission(adminProfile,'settings')
        await upsertBookingSetting('portal',requestBody,true)
        return json(200,{success:true})
      }

      if(request.method==='PATCH'&&id==='booking-fields'){
        requireSuperAdmin(adminProfile)
        const fields=normalizeBookingFieldDefinitions(requestBody.fields ?? requestBody)
        await upsertBookingSetting('booking_fields',fields,true)
        return json(200,{success:true,fields})
      }

      if(request.method==='PATCH'&&id==='integrations'){
        requireSkybookPermission(adminProfile,'settings')
        await upsertBookingSetting('integrations',requestBody,false)
        return json(200,{success:true})
      }

      if(request.method==='PATCH'&&id==='reporting-settings'){
        requireSkybookPermission(adminProfile,'reports')
        await upsertBookingSetting('reporting',requestBody,false)
        return json(200,{success:true})
      }

      if(request.method==='GET'&&id==='users'){
        requireSuperAdmin(adminProfile)
        return json(200,{admin_users:await listSkybookAdminUsers(),permission_catalog:SKYBOOK_PERMISSION_CATALOG,role_defaults:SKYBOOK_ROLE_DEFAULTS})
      }

      if(request.method==='POST'&&id==='users'){
        requireSuperAdmin(adminProfile)
        return json(200,await upsertSkybookAdminUser(requestBody))
      }

      if(request.method==='PATCH'&&id==='users'&&subresource){
        requireSuperAdmin(adminProfile)
        return json(200,await upsertSkybookAdminUser({...requestBody,id:subresource}))
      }

      if(request.method==='POST'&&id==='service-images'){
        requireSkybookPermission(adminProfile,'services')
        const formData=await request.formData()
        const file=formData.get('file') as File|null
        if(!file)throw new Error('No file uploaded.')
        const ext=file.name.split('.').pop()?.toLowerCase()||'jpg'
        if(!['jpg','jpeg','png','webp','avif'].includes(ext))throw new Error('Only image files are allowed.')
        const storagePath=`${crypto.randomUUID()}.${ext}`
        const bytes=await file.arrayBuffer()
        const {error}=await adminClient.storage.from(SERVICE_IMAGE_BUCKET).upload(storagePath,bytes,{contentType:file.type,upsert:false})
        if(error)throw new Error(error.message)
        const publicUrl=`${supabaseUrl}/storage/v1/object/public/${SERVICE_IMAGE_BUCKET}/${storagePath}`
        return json(200,{url:publicUrl})
      }

      if(request.method==='GET'&&id==='reviews'){
        requireSkybookPermission(adminProfile,'bookings')
        const statusFilter=new URL(request.url).searchParams.get('status')||''
        return json(200,{reviews:await listAdminReviews(statusFilter)})
      }

      if(request.method==='PATCH'&&id==='reviews'&&subresource){
        requireSkybookPermission(adminProfile,'bookings')
        return json(200,await updateReviewStatus(subresource,requestBody))
      }

      if(request.method==='POST'&&id==='change-password'){
        const newPassword=normalizeText(requestBody.new_password)
        if(!newPassword || newPassword.length<8)throw new Error('New password must be at least 8 characters.')
        const { error:pwError }=await adminClient.auth.admin.updateUserById(user.id,{password:newPassword})
        if(pwError)throw new Error(pwError.message||'Password update failed.')
        await adminClient.from('app_users').update({must_change_password:false}).eq('id',user.id)
        return json(200,{success:true})
      }
    }

    // ── Developer portal routes ─────────────────────────────────────────────
    if(resource==='developer'){
      const devToken=request.headers.get('x-dev-token')||''
      const expectedToken=normalizeText(Deno.env.get('DEV_PORTAL_TOKEN'))
      if(!expectedToken||!devToken||devToken!==expectedToken)return json(401,{error:'Developer portal access denied.'})

      if(request.method==='GET'&&id==='users'){
        return json(200,{users:await listSkybookAdminUsers()})
      }

      if(request.method==='POST'&&id==='users'){
        return json(200,await upsertSkybookAdminUser(requestBody))
      }

      if(request.method==='PATCH'&&id==='users'&&subresource){
        return json(200,await upsertSkybookAdminUser({...requestBody,id:subresource}))
      }

      if(request.method==='DELETE'&&id==='users'&&subresource){
        await adminClient.from('app_users').delete().eq('id',subresource)
        await adminClient.auth.admin.deleteUser(subresource)
        return json(200,{success:true})
      }

      if(request.method==='GET'&&id==='system'){
        const [bookingCounts,emailCounts,customerCount,serviceCount]=await Promise.all([
          adminClient.from('bookings').select('status',{count:'exact',head:false}),
          adminClient.from('email_logs').select('status',{count:'exact',head:false}),
          adminClient.from('customers').select('id',{count:'exact',head:true}),
          adminClient.from('services').select('id',{count:'exact',head:true})
        ])
        const bookingsByStatus:Record<string,number>={}
        ;(bookingCounts.data||[]).forEach((row:{status:string})=>{ bookingsByStatus[row.status]=(bookingsByStatus[row.status]||0)+1 })
        const emailsByStatus:Record<string,number>={}
        ;(emailCounts.data||[]).forEach((row:{status:string})=>{ emailsByStatus[row.status]=(emailsByStatus[row.status]||0)+1 })
        return json(200,{
          bookings:{total:(bookingCounts.data||[]).length,by_status:bookingsByStatus},
          emails:{total:(emailCounts.data||[]).length,by_status:emailsByStatus},
          customers:customerCount.count||0,
          services:serviceCount.count||0
        })
      }
    }

    return json(404,{error:'Route not found.'})
  }catch(error){
    const msg=error instanceof Error ? error.message : ((error as {message?:string})?.message ? String((error as {message?:string}).message) : 'Unexpected booking API error.')
    return json(400,{error:msg})
  }
})
