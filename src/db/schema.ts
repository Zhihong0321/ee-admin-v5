import { pgTable, serial, bigserial, text, integer, timestamp, numeric, boolean, jsonb } from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';
import { sql } from 'drizzle-orm';

// Agent Table
//
// RETIRED as a source of truth (2026-07-20). Kept only so historical rows remain
// inspectable and so `user.linked_agent_profile` still points somewhere. No
// application code should read from this table — identity, names and profile data
// all live on `user`. See migrations/2026-07-20b-retire-agent-table-user-only.sql.
export const agents = pgTable('agent', {
  id: serial('id').primaryKey(),
  bubble_id: text('bubble_id'),
  name: text('name'),
  email: text('email'),
  contact: text('contact'),
  agent_type: text('agent_type'),
  address: text('address'),
  bankin_account: text('bankin_account'),
  banker: text('banker'),
  ic_front: text('ic_front'),  // Agent employee IC front (already exists in Postgres!)
  ic_back: text('ic_back'),    // Agent employee IC back (already exists in Postgres!)
  created_at: timestamp('created_at').defaultNow(),
  updated_at: timestamp('updated_at').defaultNow(),
  last_synced_at: timestamp('last_synced_at'),
});

// User Table
export const users = pgTable('user', {
  id: serial('id').primaryKey(),
  bubble_id: text('bubble_id'),
  name: text('name'),
  email: text('email'), // Added to match Bubble authentication.email
  // Profile fields formerly read off the agent table. Backfilled 2026-07-20; the
  // user row is now the only place the app reads these from.
  contact: text('contact'),
  address: text('address'),
  bankin_account: text('bankin_account'),
  banker: text('banker'),
  ic_front: text('ic_front'),
  ic_back: text('ic_back'),
  agent_type: text('agent_type'),
  linked_agent_profile: text('linked_agent_profile'), // historical back-link to agent.bubble_id
  agent_code: text('agent_code'),
  dealership: text('dealership'),
  profile_picture: text('profile_picture'),
  offer_letter: text('offer_letter'),
  employment_letter: text('employment_letter'),
  user_signed_up: boolean('user_signed_up'),
  access_level: text('access_level').array(),
  outsource_role: text('outsource_role'),
  outsource_parent_user_id: integer('outsource_parent_user_id'),
  outsource_notes: text('outsource_notes'),
  created_date: timestamp('created_date'),
  created_at: timestamp('created_at').defaultNow(),
  updated_at: timestamp('updated_at').defaultNow(),
  last_synced_at: timestamp('last_synced_at'),
});

export const usersRelations = relations(users, ({ one }) => ({
  agent: one(agents, {
    fields: [users.linked_agent_profile],
    references: [agents.bubble_id],
  }),
}));

export const agentsRelations = relations(agents, ({ many }) => ({
  users: many(users),
}));

// Department management tables
export const departments = pgTable('department', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description'),
  created_at: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updated_at: timestamp('updated_at', { withTimezone: true }).defaultNow(),
});

export const departmentMembers = pgTable('department_member', {
  id: serial('id').primaryKey(),
  department_id: integer('department_id').notNull(),
  user_id: integer('user_id').notNull(),
  role: text('role').notNull(),
  created_at: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updated_at: timestamp('updated_at', { withTimezone: true }).defaultNow(),
});

// Consolidated Invoice Table
export const invoices = pgTable('invoice', {
  id: serial('id').primaryKey(),
  bubble_id: text('bubble_id'),
  invoice_id: integer('invoice_id'),
  invoice_number: text('invoice_number'),
  total_amount: numeric('total_amount'),
  invoice_date: timestamp('invoice_date', { withTimezone: true }),
  status: text('status'),
  is_latest: boolean('is_latest').default(true),
  share_token: text('share_token'),
  linked_invoice_item: text('linked_invoice_item').array(), // ARRAY of invoice item bubble_ids

  // Linked records (Bubble relationships)
  linked_customer: text('linked_customer'), // Customer bubble_id
  linked_agent: text('linked_agent'), // Agent bubble_id
  linked_payment: text('linked_payment').array(), // ARRAY of payment bubble_ids
  linked_seda_registration: text('linked_seda_registration'), // SEDA registration bubble_id
  linked_roof_image: text('linked_roof_image').array(), // Invoice Office roof images
  pv_system_drawing: text('pv_system_drawing').array(), // Invoice Office PV system drawings
  site_assessment_image: text('site_assessment_image').array(), // Site assessment images (live DB col 144)

  // Customer segment for this invoice: 'residential' | 'commercial' | 'factory'. NULL = not yet classified.
  customer_segment: text('customer_segment'),
  package_type: text('package_type'), // Preset package type chosen by admin (see src/lib/invoice-package-types.ts)

  // Commission Eligibility Fields
  amount_eligible_for_comm: numeric('amount_eligible_for_comm'),
  eligible_amount_description: text('eligible_amount_description'),
  referral_commission_paid_amount: numeric('referral_commission_paid_amount', { precision: 12, scale: 2 })
    .notNull()
    .default('0'), // Cumulative referral fee paid for this invoice (MYR)

  // Calculated Fields (synced from Bubble)
  percent_of_total_amount: numeric('percent_of_total_amount'), // Payment percentage (0-100)
  paid_amount: numeric('paid_amount').default('0'), // Sum of verified payments linked to this invoice
  balance_due: numeric('balance_due'), // Remaining balance due
  paid: boolean('paid').default(false), // Whether invoice is fully paid
  first_payment_date: timestamp('1st_payment_date', { withTimezone: true }), // mapped to existing DB column 1st_payment_date
  full_payment_date: timestamp('full_payment_date', { withTimezone: true }), // Date when invoice was fully paid
  last_payment_date: timestamp('last_payment_date', { withTimezone: true }), // Date of last payment received

  // Legacy Columns (kept for backward compatibility)
  amount: numeric('amount'),
  dealercode: text('dealercode'),
  approval_status: text('approval_status'),
  case_status: text('case_status'),

  // Timestamps
  created_at: timestamp('created_at', { withTimezone: true }),
  updated_at: timestamp('updated_at', { withTimezone: true }),
  template_id: text('template_id'),
  created_by: text('created_by'),
  is_deleted: boolean('is_deleted').default(false),
  deleted_at: timestamp('deleted_at', { withTimezone: true }),
});

// Snapshot Table
export const invoice_snapshots = pgTable('invoice_snapshot', {
  id: serial('id').primaryKey(),
  invoice_id: integer('invoice_id'),
  version: integer('version').notNull(),
  snapshot_data: text('snapshot_data'),
  created_at: timestamp('created_at', { withTimezone: true }),
  created_by: text('created_by'),
});

// Customer Table
export const customers = pgTable('customer', {
  id: serial('id').primaryKey(),
  customer_id: text('customer_id'),
  name: text('name'),
  email: text('email'),
  phone: text('phone'),
  address: text('address'),
  city: text('city'),
  state: text('state'),
  postcode: text('postcode'),
  ic_number: text('ic_number'),
  bank_name: text('bank_name'),
  bank_account: text('bank_account'),
  tin: text('tin'),
  remark: text('remark'),
  linked_seda_registration: text('linked_seda_registration'),
  linked_old_customer: text('linked_old_customer'),
  notes: text('notes'),
  version: integer('version').default(1),
  updated_by: text('updated_by'),
  created_by: text('created_by'),
  created_at: timestamp('created_at').defaultNow(),
  updated_at: timestamp('updated_at').defaultNow(),
  last_synced_at: timestamp('last_synced_at'),
});

// Referral Table
export const referrals = pgTable('referral', {
  id: serial('id').primaryKey(),
  bubble_id: text('bubble_id'),
  linked_customer_profile: text('linked_customer_profile'),
  name: text('name'),
  relationship: text('relationship'),
  mobile_number: text('mobile_number'),
  status: text('status').default('Pending'),
  created_at: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updated_at: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  linked_agent: text('linked_agent'),
  // preferred_agent_log: text('preferred_agent_log'), // WARNING: Missing in PROD DB
  deal_value: numeric('deal_value', { precision: 10, scale: 2 }).default('0'),
  commission_earned: numeric('commission_earned', { precision: 10, scale: 2 }).default('0'),
  linked_invoice: text('linked_invoice'),
  // Scan cache. NULL = never scanned. Up to 5 candidates; confirmed link stays in linked_invoice.
  possible_linked_invoices: jsonb('possible_linked_invoices'),
  project_type: text('project_type'),
});

// Customer History Table (Temporal Archive)
export const customer_history = pgTable('customer_history', {
  history_id: serial('history_id').primaryKey(),
  customer_id: integer('customer_id'), // References the main customer.id
  name: text('name'),
  email: text('email'),
  phone: text('phone'),
  address: text('address'),
  city: text('city'),
  state: text('state'),
  postcode: text('postcode'),
  ic_number: text('ic_number'),
  notes: text('notes'),
  version: integer('version'),
  changed_by: text('changed_by'),
  changed_at: timestamp('changed_at').defaultNow(),
  change_operation: text('change_operation'), // 'UPDATE' or 'DELETE'
});

// Customer Snapshot Table - Automatic snapshots on UPDATE/DELETE
export const customer_snapshots = pgTable('customer_snapshot', {
  snapshot_id: serial('snapshot_id').primaryKey(),
  customer_id: integer('customer_id').references(() => customers.id, { onDelete: 'cascade' }).notNull(),
  // Snapshot of all customer fields
  customer_id_text: text('customer_id_text'), // Original customer.customer_id
  name: text('name'),
  email: text('email'),
  phone: text('phone'),
  address: text('address'),
  city: text('city'),
  state: text('state'),
  postcode: text('postcode'),
  ic_number: text('ic_number'),
  linked_seda_registration: text('linked_seda_registration'),
  linked_old_customer: text('linked_old_customer'),
  notes: text('notes'),
  version: integer('version'),
  updated_by: text('updated_by'),
  created_by: text('created_by'),
  created_at: timestamp('created_at'),
  updated_at: timestamp('updated_at'),
  last_synced_at: timestamp('last_synced_at'),
  // Snapshot metadata
  snapshot_operation: text('snapshot_operation').notNull(), // 'UPDATE' or 'DELETE'
  snapshot_created_at: timestamp('snapshot_created_at').defaultNow().notNull(),
  snapshot_created_by: text('snapshot_created_by'),
});

// SEDA Registration Table
export const sedaRegistration = pgTable('seda_registration', {
  id: serial('id').primaryKey(),
  bubble_id: text('bubble_id'),
  last_synced_at: timestamp('last_synced_at', { withTimezone: true }),
  created_at: timestamp('created_at', { withTimezone: true }),
  updated_at: timestamp('updated_at', { withTimezone: true }),
  mapper_status: text('mapper_status'),
  created_by: text('created_by'),
  drawing_system_submitted: text('drawing_system_submitted'),
  modified_date: timestamp('modified_date', { withTimezone: true }),
  state: text('state'),
  redex_status: text('redex_status'),
  roof_images: text('roof_images').array(),
  sunpeak_hours: numeric('sunpeak_hours'),
  system_size_in_form_kwp: numeric('system_size_in_form_kwp'),
  created_date: timestamp('created_date', { withTimezone: true }),
  agent: text('agent'),
  project_price: numeric('project_price'),
  system_size: numeric('system_size'),
  city: text('city'),
  linked_customer: text('linked_customer'),
  inverter_kwac: numeric('inverter_kwac'),
  slug: text('slug'),
  estimated_monthly_saving: numeric('estimated_monthly_saving'),
  average_tnb: numeric('average_tnb'),
  price_category: text('price_category'),
  g_electric_folder_link: text('g_electric_folder_link'),
  g_roof_folder_link: text('g_roof_folder_link'),
  installation_address: text('installation_address'),
  linked_invoice: text('linked_invoice').array(),
  customer_signature: text('customer_signature'),
  email: text('email'),
  ic_copy_back: text('ic_copy_back'),
  ic_copy_front: text('ic_copy_front'),
  tnb_bill_3: text('tnb_bill_3'),
  tnb_bill_1: text('tnb_bill_1'),
  tnb_meter: text('tnb_meter'),
  e_contact_no: text('e_contact_no'),
  tnb_bill_2: text('tnb_bill_2'),
  tnb_bills_12_months: text('tnb_bills_12_months').array(),
  tnb_bills_12_months_requested_at: timestamp('tnb_bills_12_months_requested_at', { withTimezone: true }),
  tnb_bills_12_months_note: text('tnb_bills_12_months_note'),
  drawing_pdf_system: text('drawing_pdf_system').array(),
  e_contact_name: text('e_contact_name'),
  seda_status: text('seda_status'),
  version: integer('version'),
  nem_application_no: text('nem_application_no'),
  application_type: text('application_type'),
  e_contact_relationship: text('e_contact_relationship'),
  ic_no: text('ic_no'),
  tax_document: text('tax_document'),
  request_drawing_date: timestamp('request_drawing_date', { withTimezone: true }),
  phase_type: text('phase_type'),
  special_remark: text('special_remark'),
  tnb_account_no: text('tnb_account_no'),
  nem_cert: text('nem_cert'),
  property_ownership_prove: text('property_ownership_prove'),
  inverter_serial_no: text('inverter_serial_no'),
  tnb_meter_install_date: timestamp('tnb_meter_install_date', { withTimezone: true }),
  tnb_meter_status: text('tnb_meter_status'),
  first_completion_date: timestamp('first_completion_date', { withTimezone: true }),
  e_contact_mykad: text('e_contact_mykad'),
  mykad_pdf: text('mykad_pdf'),
  nem_type: text('nem_type'),
  postcode: text('postcode'),
  e_email: text('e_email'),
  redex_remark: text('redex_remark'),
  site_images: text('site_images').array(),
  company_registration_no: text('company_registration_no'),
  ssm_form_9: text('ssm_form_9'),
  ssm_form_49: text('ssm_form_49'),
  director_ic_front: text('director_ic_front'),
  director_ic_back: text('director_ic_back'),
  company_stamp: text('company_stamp'),
  ssm_registration: text('ssm_registration'),
  applicant_name: text('applicant_name'),
  commercial_docs_completed: boolean('commercial_docs_completed'),
  drawing_system_actual: text('drawing_system_actual').array(),
  check_tnb_bill_and_meter_image: text('check_tnb_bill_and_meter_image'),
  check_mykad: text('check_mykad'),
  check_ownership: text('check_ownership'),
  check_fill_in_detail: text('check_fill_in_detail'),
  drawing_engineering_seda_pdf: text('drawing_engineering_seda_pdf').array(),
  // SEDA Profile Status (from SEDA Manager API)
  seda_profile_status: text('seda_profile_status'), // 'not_checked', 'not_found', 'profile_created', 'error'
  seda_profile_id: text('seda_profile_id'), // Profile ID from SEDA Manager
  seda_profile_checked_at: timestamp('seda_profile_checked_at', { withTimezone: true }), // Last check timestamp

  // Installation Address Components
  installation_address_1: text('installation_address_1'),
  installation_address_2: text('installation_address_2'),
  latitude: numeric('latitude'),
  longitude: numeric('longitude'),
});

// Invoice Template Table
export const invoice_templates = pgTable('invoice_template', {
  id: serial('id').primaryKey(),
  bubble_id: text('bubble_id'),
  template_name: text('template_name'),
  company_name: text('company_name'),
  company_address: text('company_address'),
  company_phone: text('company_phone'),
  company_email: text('company_email'),
  sst_registration_no: text('sst_registration_no'),
  bank_name: text('bank_name'),
  bank_account_no: text('bank_account_no'),
  bank_account_name: text('bank_account_name'),
  logo_url: text('logo_url'),
  terms_and_conditions: text('terms_and_conditions'),
  active: boolean('active').default(true),
  is_default: boolean('is_default').default(false),
  created_by: text('created_by'),
  created_at: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updated_at: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  disclaimer: text('disclaimer'),
  apply_sst: boolean('apply_sst').default(false),
});

// Payment Table
export const payments = pgTable('payment', {
  id: serial('id').primaryKey(),
  bubble_id: text('bubble_id'),
  last_synced_at: timestamp('last_synced_at', { withTimezone: true }),
  created_at: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updated_at: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  modified_date: timestamp('modified_date', { withTimezone: true }),
  amount: numeric('amount'),
  created_date: timestamp('created_date', { withTimezone: true }),
  payment_date: timestamp('payment_date', { withTimezone: true }),
  payment_index: numeric('payment_index'),
  epp_month: numeric('epp_month'),
  bank_charges: numeric('bank_charges'),
  remark: text('remark'),
  payment_method_v2: text('payment_method_v2'),
  linked_invoice: text('linked_invoice'),
  linked_customer: text('linked_customer'),
  terminal: text('terminal'),
  attachment: text('attachment').array(),
  verified_by: text('verified_by'),
  payment_method: text('payment_method'),
  edit_history: text('edit_history'),
  log: text('log'),
  issuer_bank: text('issuer_bank'),
  created_by: text('created_by'),
  linked_agent: text('linked_agent'),
  epp_type: text('epp_type'),
  epp_cost: numeric('epp_cost'),
});

// Submitted Payment Table
export const submitted_payments = pgTable('submitted_payment', {
  id: serial('id').primaryKey(),
  bubble_id: text('bubble_id'),
  last_synced_at: timestamp('last_synced_at', { withTimezone: true }),
  created_at: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updated_at: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  created_date: timestamp('created_date', { withTimezone: true }),
  modified_date: timestamp('modified_date', { withTimezone: true }),
  payment_date: timestamp('payment_date', { withTimezone: true }),
  payment_index: numeric('payment_index'),
  epp_month: numeric('epp_month'),
  bank_charges: numeric('bank_charges'),
  amount: numeric('amount'),
  issuer_bank: text('issuer_bank'),
  payment_method_v2: text('payment_method_v2'),
  terminal: text('terminal'),
  epp_type: text('epp_type'),
  status: text('status'),
  payment_method: text('payment_method'),
  created_by: text('created_by'),
  linked_agent: text('linked_agent'),
  remark: text('remark'),
  linked_invoice: text('linked_invoice'),
  linked_customer: text('linked_customer'),
  attachment: text('attachment').array(),
  verified_by: text('verified_by'),
  edit_history: text('edit_history'),
  log: text('log'),
});

// Invoice Items Table (CRITICAL: Was missing from schema!)
export const invoice_items = pgTable('invoice_item', {
  id: serial('id').primaryKey(),
  bubble_id: text('bubble_id').notNull(),
  last_synced_at: timestamp('last_synced_at', { withTimezone: true }),
  created_at: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updated_at: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  description: text('description'),
  modified_date: timestamp('modified_date', { withTimezone: true }),
  qty: numeric('qty'),
  amount: numeric('amount'),
  unit_price: numeric('unit_price'),
  created_by: text('created_by'),
  created_date: timestamp('created_date', { withTimezone: true }),
  is_a_package: boolean('is_a_package'),
  inv_item_type: text('inv_item_type'),
  linked_package: text('linked_package'),
  epp: numeric('epp'),
  linked_invoice: text('linked_invoice'),
  sort: numeric('sort'),
  linked_voucher: text('linked_voucher'),
  voucher_remark: text('voucher_remark'),
});

// Sync Progress Table - for tracking sync operation progress
export const sync_progress = pgTable('sync_progress', {
  id: serial('id').primaryKey(),
  session_id: text('session_id').notNull().unique(),
  status: text('status').notNull(), // 'running', 'completed', 'error'
  total_invoices: integer('total_invoices').notNull().default(0),
  synced_invoices: integer('synced_invoices').notNull().default(0),
  current_invoice_id: text('current_invoice_id'),
  date_from: text('date_from'),
  date_to: text('date_to'),
  error_message: text('error_message'),
  started_at: timestamp('started_at', { withTimezone: true }).defaultNow(),
  updated_at: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  completed_at: timestamp('completed_at', { withTimezone: true }),
});

// Schema Descriptions Table - for storing column descriptions for documentation
export const schema_descriptions = pgTable('schema_descriptions', {
  id: serial('id').primaryKey(),
  table_name: text('table_name').notNull(),
  column_name: text('column_name').notNull(),
  description: text('description').notNull(),
  data_type: text('data_type'),
  is_nullable: text('is_nullable'),
  column_default: text('column_default'),
  created_at: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updated_at: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  updated_by: text('updated_by'),
});

// Invoice Edit History Table - Audit trail for all invoice edits
export const invoice_edit_history = pgTable('invoice_edit_history', {
  id: serial('id').primaryKey(),
  invoice_id: integer('invoice_id').references(() => invoices.id).notNull(),
  invoice_number: text('invoice_number'),
  entity_type: text('entity_type').notNull(),       // 'invoice_item' | 'invoice'
  entity_id: text('entity_id'),                      // bubble_id of edited entity
  action_type: text('action_type').notNull(),        // 'update' | 'create' | 'delete'
  changes: jsonb('changes').notNull(),               // [{ field, before, after }]
  edited_by_name: text('edited_by_name'),
  edited_by_phone: text('edited_by_phone'),
  edited_by_user_id: text('edited_by_user_id'),
  edited_by_role: text('edited_by_role'),
  edited_at: timestamp('edited_at', { withTimezone: true }).defaultNow(),
});

export const invoiceEditHistoryRelations = relations(invoice_edit_history, ({ one }) => ({
  invoice: one(invoices, {
    fields: [invoice_edit_history.invoice_id],
    references: [invoices.id],
  }),
}));

// Voucher Table
export const vouchers = pgTable('voucher', {
  id: serial('id').primaryKey(),
  bubble_id: text('bubble_id'),
  title: text('title'),
  voucher_code: text('voucher_code'),
  voucher_type: text('voucher_type'),
  deductable_from_commission: integer('deductable_from_commission'),
  description: text('invoice_description'), // Mapped from invoice_description
  terms_conditions: text('terms_conditions'),
  created_by: text('created_by'),
  created_at: timestamp('created_at', { withTimezone: true }),
  updated_at: timestamp('updated_at', { withTimezone: true }),
  last_synced_at: timestamp('last_synced_at', { withTimezone: true }),
});

// Product Table
export const products = pgTable('product', {
  id: serial('id').primaryKey(),
  bubble_id: text('bubble_id'),
  active: boolean('active'),
  cost_price: numeric('cost_price'),
  created_at: timestamp('created_at', { withTimezone: true }),
  created_by: text('created_by'),
  created_date: timestamp('created_date', { withTimezone: true }),
  description: text('description'),
  image: text('image'),
  inventory: boolean('inventory'),
  inverter_rating: integer('inverter_rating'),
  label: text('label'),
  last_synced_at: timestamp('last_synced_at', { withTimezone: true }),
  linked_brand: text('linked_brand'),
  linked_category: text('linked_category'),
  modified_date: timestamp('modified_date', { withTimezone: true }),
  name: text('name'),
  pdf_product: text('pdf_product'),
  product_warranty_desc: text('product_warranty_desc'),
  selling_price: numeric('selling_price'),
  solar_output_rating: integer('solar_output_rating'),
  updated_at: timestamp('updated_at', { withTimezone: true }),
  warranty_link: text('warranty_link'),
  warranty_name: text('warranty_name'),
});

// Package Table
export const packages = pgTable('package', {
  id: serial('id').primaryKey(),
  bubble_id: text('bubble_id'),
  active: boolean('active'),
  created_at: timestamp('created_at', { withTimezone: true }),
  created_by: text('created_by'),
  created_date: timestamp('created_date', { withTimezone: true }),
  invoice_desc: text('invoice_desc'),
  last_synced_at: timestamp('last_synced_at', { withTimezone: true }),
  linked_package_item: text('linked_package_item').array(), // ARRAY
  max_discount: integer('max_discount'),
  modified_date: timestamp('modified_date', { withTimezone: true }),
  need_approval: boolean('need_approval'),
  package_name: text('package_name'),
  panel: text('panel'),
  panel_qty: integer('panel_qty'),
  password: text('password'),
  price: numeric('price'),
  special: boolean('special'),
  type: text('type'),
  updated_at: timestamp('updated_at', { withTimezone: true }),
  nett_price: numeric('nett_price'),
});

export const hybridInverterUpgradeRules = pgTable('hybrid_inverter_upgrade_rule', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  bubble_id: text('bubble_id').notNull().unique(),
  rule_type: text('rule_type').notNull(),
  phase_scope: text('phase_scope'),
  from_model_code: text('from_model_code'),
  from_product_bubble_id: text('from_product_bubble_id'),
  from_product_name_snapshot: text('from_product_name_snapshot'),
  to_model_code: text('to_model_code'),
  to_product_bubble_id: text('to_product_bubble_id'),
  to_product_name_snapshot: text('to_product_name_snapshot'),
  addon_model_code: text('addon_model_code'),
  addon_product_bubble_id: text('addon_product_bubble_id'),
  addon_product_name_snapshot: text('addon_product_name_snapshot'),
  price_amount: numeric('price_amount', { precision: 12, scale: 2 }).notNull(),
  currency_code: text('currency_code').default('MYR').notNull(),
  stock_ready: boolean('stock_ready').default(false).notNull(),
  active: boolean('active').default(true).notNull(),
  notes: text('notes'),
  sort_order: integer('sort_order').default(0).notNull(),
  created_at: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updated_at: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// Invoice Audit Log Table - Shared audit table used by both EE-Admin and Agent OS
export const invoice_audit_log = pgTable('invoice_audit_log', {
  id: serial('id').primaryKey(),
  invoice_id: integer('invoice_id'),
  invoice_number: text('invoice_number'),
  entity_type: text('entity_type').notNull(),
  entity_id: text('entity_id'),
  action_type: text('action_type').notNull(),
  changes: jsonb('changes').notNull().default([]),
  row_old: jsonb('row_old'),
  row_new: jsonb('row_new'),
  actor_user_id: text('actor_user_id'),
  actor_phone: text('actor_phone'),
  actor_name: text('actor_name'),
  actor_role: text('actor_role'),
  source_app: text('source_app'),
  db_user: text('db_user'),
  application_name: text('application_name'),
  client_addr: text('client_addr'),
  txid: text('txid'),
  edited_at: timestamp('edited_at', { withTimezone: true }).notNull().defaultNow(),
});

// Shared cross-app activity log.
//
// Every app connected to prod_main writes here — this is NOT an EE-Admin table.
// One row per meaningful user action (create/update/delete/save/print/send).
// 30-day retention unless `retain_until` is set.
//
// Read SOP-SCHEMA-Activity-log.md before writing to it. Three traps:
//   - `action` and `entity_type` are open taxonomies. Never constrain them and
//     never filter reads to a hardcoded list — unknown verbs must surface.
//   - `actor_user_id` is `user.id` (INTEGER). A bubble_id belongs in `actor_ref`.
//   - Anything not in this schema goes in `metadata`, not a new column.
//
// Distinct from `invoice_audit_log`, which keeps full before/after field diffs
// for invoices forever. An invoice edit writes to both.
export const activity_log = pgTable('activity_log', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  // Which app wrote this row
  app: text('app').notNull(),
  app_env: text('app_env'),
  source_url: text('source_url'),
  // Who did it
  actor_kind: text('actor_kind').notNull().default('user'),
  actor_user_id: integer('actor_user_id'),
  actor_ref: text('actor_ref'),
  actor_name: text('actor_name'),
  actor_role: text('actor_role'),
  // What happened
  action: text('action').notNull(),
  entity_type: text('entity_type'),
  entity_id: text('entity_id'),
  entity_label: text('entity_label'),
  description: text('description'),
  fields: text('fields').array(),
  status: text('status').notNull().default('success'),
  error_message: text('error_message'),
  // Context
  request_id: text('request_id'),
  ip: text('ip'),
  user_agent: text('user_agent'),
  metadata: jsonb('metadata').notNull().default({}),
  // Time and lifecycle
  occurred_at: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
  retain_until: timestamp('retain_until', { withTimezone: true }),
});

// App Settings Table
export const app_settings = pgTable('app_settings', {
  id: serial('id').primaryKey(),
  key: text('key').unique().notNull(),
  value: text('value'),
  updated_at: timestamp('updated_at').defaultNow(),
});

// Invoice Edit Requests Table (created by Solar Calculator v2 / Agent OS)
export type InvoiceEditRequestStatus = 'pending' | 'approved' | 'rejected' | 'cancelled';

export interface InvoiceEditRequestAddonItem {
  description: string;
  qty: number;
  unit_price: number;
  total_price: number;
}

export const invoice_edit_requests = pgTable('invoice_edit_request', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  bubble_id: text('bubble_id').notNull().unique(),
  linked_invoice: text('linked_invoice').notNull(),
  invoice_number: text('invoice_number'),
  linked_customer: text('linked_customer'),
  customer_name: text('customer_name'),
  status: text('status').notNull().default('pending'),
  special_discount_type: text('special_discount_type'),
  special_discount_value: numeric('special_discount_value', { precision: 12, scale: 2 }),
  special_discount_amount: numeric('special_discount_amount', { precision: 12, scale: 2 }).notNull().default('0'),
  special_discount_label: text('special_discount_label'),
  addon_items: jsonb('addon_items').$type<InvoiceEditRequestAddonItem[]>().notNull().default([]),
  addon_items_total: numeric('addon_items_total', { precision: 12, scale: 2 }).notNull().default('0'),
  net_amount_delta: numeric('net_amount_delta', { precision: 12, scale: 2 }).notNull().default('0'),
  invoice_total_before: numeric('invoice_total_before', { precision: 12, scale: 2 }),
  estimated_total_after: numeric('estimated_total_after', { precision: 12, scale: 2 }),
  reason: text('reason').notNull(),
  attachment_urls: text('attachment_urls').array().notNull().default(sql`ARRAY[]::text[]`),
  requested_by_user_id: text('requested_by_user_id'),
  requested_by_bubble_id: text('requested_by_bubble_id'),
  requested_by_name: text('requested_by_name'),
  requested_by_phone: text('requested_by_phone'),
  requested_by_role: text('requested_by_role'),
  cancelled_at: timestamp('cancelled_at', { withTimezone: true }),
  cancelled_by_user_id: text('cancelled_by_user_id'),
  cancelled_by_name: text('cancelled_by_name'),
  reviewed_by_user_id: text('reviewed_by_user_id'),
  reviewed_by_name: text('reviewed_by_name'),
  reviewed_at: timestamp('reviewed_at', { withTimezone: true }),
  admin_remark: text('admin_remark'),
  applied_at: timestamp('applied_at', { withTimezone: true }),
  applied_invoice_total_after: numeric('applied_invoice_total_after', { precision: 12, scale: 2 }),
  applied_item_bubble_ids: text('applied_item_bubble_ids').array().notNull().default(sql`ARRAY[]::text[]`),
  created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updated_at: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
