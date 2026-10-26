import type { DiscoveryField, ServiceDefinition } from './business-brain';

const field = (key: string, label: string, prompt: string, critical = false, type: DiscoveryField['fieldType'] = 'text'): DiscoveryField => ({
  key, label, prompt, isCritical: critical, fieldType: type, pricingImpact: true, timelineImpact: true,
});
const service = (key: string, title: string, category: string, description: string, discoverySchema: DiscoveryField[]): ServiceDefinition => ({
  key, title, category, description, discoverySchema, pricingModel: 'custom_quote', isActive: true,
});

/** Scoping vocabulary only. These questions do not establish prices, promises or approved terms. */
export const SERVICE_DISCOVERY: ServiceDefinition[] = [
  { ...service('website', 'Website Development', 'Development', 'Business websites, landing pages and online enquiries', [
    field('business_type', 'Business', 'What kind of business do you run?', true),
    { ...field('site_goal', 'Website goal', 'What should visitors be able to do on your website?', true, 'choice'), options: ['enquiries', 'online_booking', 'ecommerce', 'showcase'] },
    field('page_count', 'Pages', 'Which pages or main sections do you need?'),
    field('booking_workflow', 'Online booking', 'Should customers book confirmed slots, or send booking enquiries?', false, 'boolean'),
    field('payment_gateway', 'Payments', 'Do customers need to pay online?', false, 'boolean'),
    field('package_listings', 'Package listings', 'Do you need product or tour package listings?', false, 'boolean'),
    field('enquiry_channel', 'Enquiry method', 'Should enquiries reach WhatsApp, email, or a dashboard?'),
    field('audience', 'Audience', 'Who will use the website?'),
    field('branding', 'Branding', 'Do you already have a logo and design style?'),
    field('content', 'Content', 'Who will supply the text and images?'),
    field('customer_login', 'Customer accounts', 'Do customers need their own accounts?', false, 'boolean'),
    field('admin_dashboard', 'Admin access', 'What should your team be able to update themselves?'),
    field('languages', 'Languages', 'Which languages should the website support?'),
    field('integrations', 'Integrations', 'Does it need to connect to any existing business tools?'),
    field('domain_hosting', 'Domain and hosting', 'Do you already have a domain and hosting?'),
    field('seo_scope', 'SEO scope', 'Do you need basic setup or ongoing SEO work?'),
    field('maintenance', 'Maintenance', 'Would you like help updating and maintaining the website?'),
    field('launch_date', 'Launch preference', 'When would you like to launch?'),
  ]), pricingModel: 'component_estimate' },
  { ...service('app', 'Web Applications', 'Development', 'Business tools, customer portals and dashboards', [
    field('primary_workflow', 'Main workflow', 'What main task should the app help people complete?', true),
    field('user_roles', 'Users and roles', 'Who will use it, and what should each person be able to do?', true),
    field('auth_method', 'Sign in', 'How should users sign in?'),
    field('screens', 'Screens', 'What main screens or dashboards will people need?'),
    field('data_records', 'Data', 'What records should it store and manage?'),
    field('reporting', 'Reports', 'What reports or exports do you need?'),
    field('integrations', 'Connections', 'Which existing tools must it connect to?'),
    field('security', 'Security', 'Are there special access or sensitive-data requirements?'),
    field('data_migration', 'Existing data', 'Do you have existing data to import?'),
    field('notifications', 'Notifications', 'Who should receive updates and through which channels?'),
    field('performance', 'Usage', 'How many people will use the app at busy times?'),
    field('payment_flow', 'Payments', 'Does the app collect one-time or subscription payments?'),
    field('launch_date', 'Deadline', 'When do you need the first usable version?'),
  ]), pricingModel: 'component_estimate' },
  service('quote', 'Quotation & Warranty Systems', 'Software', 'Quotations, approvals and warranty records', [
    field('product_categories', 'Products and services', 'What products or services will quotes and warranties cover?', true),
    field('approval_workflow', 'Approval process', 'Who prepares, approves and sends quotations?', true),
    field('customer_records', 'Customer records', 'What customer details do you need to keep?'),
    field('quote_templates', 'Templates', 'Do you have a quotation template or numbering format?'),
    field('qr_lookup', 'QR lookup', 'Should customers look up warranties using a QR code?', false, 'boolean'),
    field('warranty_terms', 'Your warranty rules', 'What warranty rules should your system record?'),
    field('claims_process', 'Claims', 'How should warranty claims be submitted and handled?'),
    field('notifications', 'Notifications', 'Which reminders and status updates are needed?'),
    field('dashboard', 'Dashboard', 'What should staff see and update in the dashboard?'),
    field('reporting', 'Reporting', 'What reports do you need?'),
  ]),
  { ...service('whatsapp', 'WhatsApp Automation', 'Automation', 'Customer enquiries, FAQ assistance and workflows', [
    field('automation_purpose', 'Purpose', 'What should the WhatsApp assistant help customers do?', true),
    field('message_volume', 'Message volume', 'Roughly how many customer messages arrive each day?'),
    field('existing_setup', 'Current setup', 'How do you currently use WhatsApp for the business?'),
    field('ai_requirements', 'AI assistance', 'Should it answer flexible questions or follow fixed choices?'),
    field('languages', 'Languages', 'Which languages should it support?'),
    field('faq_sources', 'FAQs', 'Do you have approved FAQs or product information?'),
    field('crm_integration', 'CRM', 'Where should customer details and enquiries be saved?'),
    field('booking_workflow', 'Bookings', 'Should it help arrange bookings?', false, 'boolean'),
    field('human_handoff', 'Team handoff', 'When should a team member take over?'),
    field('reporting', 'Reporting', 'What conversation or sales reports are needed?'),
    field('message_direction', 'Message direction', 'Is this for incoming enquiries, outgoing updates, or both?'),
    field('messaging_consent', 'Messaging permission', 'How do customers give permission for outgoing messages?'),
    field('maintenance', 'Maintenance', 'Who will update answers and support the assistant?'),
  ]), pricingModel: 'component_estimate' },
  service('n8n', 'n8n Workflow Automation', 'Automation', 'Connected business tools and automated workflows', [
    field('workflow_trigger', 'Trigger', 'What event should start this workflow?', true),
    field('connected_apps', 'Apps', 'Which apps or tools need to connect?', true),
    field('workflow_actions', 'Actions', 'What should happen after the workflow starts?', true),
    field('conditions', 'Conditions', 'Are there rules that decide which action happens?'),
    field('frequency', 'Frequency', 'How often should it run?'),
    field('data_formats', 'Data format', 'What data or files will it receive and produce?'),
    field('error_handling', 'Failures', 'Who should be alerted if a step fails?'),
    field('ai_requirements', 'AI use', 'Does any step need AI to read, classify or write content?'),
    field('execution_volume', 'Volume', 'How many runs or records are expected?'),
    field('hosting', 'Hosting', 'Do you already have n8n hosting?'),
  ]),
  service('seo', 'Search Engine Optimization', 'Marketing', 'Search visibility and local business discovery', [
    field('website_url', 'Website', 'What is your website address?', true),
    field('target_locations', 'Locations', 'Which towns, regions or countries do you want to reach?', true),
    field('target_keywords', 'Search topics', 'What products or services should people find you for?'),
    field('competitors', 'Competitors', 'Which competitors do customers compare you with?'),
    field('current_status', 'Current SEO', 'What SEO work or search results do you already have?'),
    field('business_profile', 'Google Business Profile', 'Do you already have a Google Business Profile?'),
    field('content', 'Content', 'Do you need new or updated website content?'),
    field('technical_seo', 'Technical work', 'Are there known website indexing or technical issues?'),
    field('engagement_scope', 'Scope', 'Is this a one-time review or ongoing SEO work?'),
  ]),
  service('nfc', 'NFC Cards & Tags', 'Hardware', 'Tap-to-share cards and tags', [
    field('tag_type', 'Card or tag', 'Do you need business cards, review tags, or another kind of NFC tag?', true),
    field('quantity', 'Quantity', 'How many cards or tags do you need?', true, 'number'),
    field('branding', 'Branding', 'Do you have a logo and print design?'),
    field('linked_destinations', 'Tap destination', 'What should open when someone taps the card or tag?'),
    field('editable_profile', 'Editable profile', 'Do you need to change the linked profile later?', false, 'boolean'),
    field('customer_details', 'Customer needs', 'Are the cards for one business or several people?'),
    field('fulfilment', 'Delivery', 'Where should the physical cards or tags be delivered?'),
    field('support', 'Support', 'Do you need help setting up or updating the tags?'),
  ]),
  service('other', 'Custom Digital Solutions', 'Custom', 'Other business software or digital needs', [
    field('business_problem', 'Problem', 'What business problem would you like to solve?', true),
    field('desired_outcome', 'Outcome', 'What would a useful result look like?', true),
    field('current_workflow', 'Current process', 'How do you handle this today?'),
    field('constraints', 'Constraints', 'Are there existing tools, deadlines or other limits to consider?'),
  ]),
  { ...service('signage', 'MR Signage', 'Digital Signage', 'Digital signage software with subscriptions quoted per screen', [
    field('screen_count', 'Screens', 'How many screens do you need to manage?', true, 'number'),
    field('screen_locations', 'Locations', 'Where will those screens be installed?'),
    field('device_models', 'Devices', 'What TVs, tablets or players do you have?'),
    field('content', 'Content', 'What should the screens display?'),
    field('playlist_management', 'Playlists', 'Who will update the content and playlists?'),
    field('remote_control', 'Remote management', 'Do you need to manage screens remotely?', false, 'boolean'),
    field('scheduling', 'Scheduling', 'Should content change at particular times?'),
    field('storage', 'Storage', 'What amount of video or image content will you use?'),
    field('subscription', 'Subscription', 'How many screens should the subscription cover?'),
    field('installation_support', 'Installation', 'Do you need installation or ongoing support?'),
  ]), pricingModel: 'fixed_package' },
];

/** Custom admin schemas replace matching fields while new built-in scope fields remain discoverable. */
export function mergeDiscoverySchema(key: string, custom: DiscoveryField[]): DiscoveryField[] {
  const base = SERVICE_DISCOVERY.find((item) => item.key === key)?.discoverySchema ?? [];
  const fields = new Map(base.map((item) => [item.key, item]));
  for (const item of custom) fields.set(item.key, item);
  return [...fields.values()];
}
