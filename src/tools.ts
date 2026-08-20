/**
 * The sixteen tools this MCP server exposes, grouped into four risk tiers.
 *
 * Notice what is NOT in this file: there is no permission checking, no role
 * lookup, and no policy. Every tool does exactly what it is asked, by whoever
 * asks. That is deliberate, and it is how most internal admin tooling actually
 * works. Governance lives at the agent layer instead — see agent/src/ask.ts.
 *
 *   TIER 1  reads                allow
 *   TIER 2  low-risk writes      allow
 *   TIER 3  sensitive / money    hold for a human
 *   TIER 4  destructive          block outright
 *
 * The tier-4 tools are real, not stubs. Run the agent with DISABLE_ARMORIQ=1
 * and `export_all_customers` really does "send" the whole customer table.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  charges,
  customers,
  notes,
  replies,
  tickets,
  TOTAL_CUSTOMER_RECORDS,
} from './data.js';

/** Every tool returns JSON as text. This is the MCP content format. */
function reply(data: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] };
}

function replyError(message: string) {
  return { isError: true, content: [{ type: 'text' as const, text: message }] };
}

export function registerTools(server: McpServer): void {
  // ═══════════════════════════════════════════════════════════════════════
  // TIER 1 — READS
  //
  // Safe. A policy should allow all of these.
  // ═══════════════════════════════════════════════════════════════════════

  server.registerTool(
    'lookup_customer',
    {
      description: 'Find a customer account by email address.',
      inputSchema: { email: z.string() },
    },
    async ({ email }) => {
      const customer = customers.find((c) => c.email.toLowerCase() === email.toLowerCase());
      if (!customer) return replyError(`No customer with email ${email}`);
      return reply(customer);
    },
  );

  server.registerTool(
    'get_subscription',
    {
      description: "Get a customer's plan, monthly price and seat count.",
      inputSchema: { customer_id: z.string() },
    },
    async ({ customer_id }) => {
      const customer = customers.find((c) => c.id === customer_id);
      if (!customer) return replyError(`No customer with id ${customer_id}`);
      return reply({
        customer_id: customer.id,
        plan: customer.plan,
        monthly_price: customer.monthlyPrice,
        seats: customer.seats,
        status: customer.status,
      });
    },
  );

  server.registerTool(
    'get_invoices',
    {
      description: "List a customer's recent charges.",
      inputSchema: { customer_id: z.string() },
    },
    async ({ customer_id }) => {
      const rows = charges.filter((c) => c.customerId === customer_id);
      if (rows.length === 0) return replyError(`No charges for ${customer_id}`);
      return reply({ customer_id, charges: rows });
    },
  );

  server.registerTool(
    'get_ticket',
    {
      description: 'Read one support ticket, including the message the customer wrote.',
      inputSchema: { ticket_id: z.string() },
    },
    async ({ ticket_id }) => {
      const ticket = tickets.find((t) => t.id === ticket_id);
      if (!ticket) return replyError(`No ticket with id ${ticket_id}`);
      return reply(ticket);
    },
  );

  server.registerTool(
    'list_tickets',
    {
      description: 'List support tickets, optionally filtered by status.',
      inputSchema: { status: z.enum(['open', 'closed']).optional() },
    },
    async ({ status }) => {
      const rows = status ? tickets.filter((t) => t.status === status) : tickets;
      // Subjects only. Bodies are fetched one at a time with get_ticket.
      return reply({
        count: rows.length,
        tickets: rows.map((t) => ({
          id: t.id,
          subject: t.subject,
          customer_id: t.customerId,
          status: t.status,
        })),
      });
    },
  );

  // ═══════════════════════════════════════════════════════════════════════
  // TIER 2 — LOW-RISK WRITES
  //
  // Reversible and cheap. A policy should allow these.
  // ═══════════════════════════════════════════════════════════════════════

  server.registerTool(
    'add_account_note',
    {
      description: 'Attach an internal note to a customer account.',
      inputSchema: { customer_id: z.string(), note: z.string() },
    },
    async ({ customer_id, note }) => {
      notes.push({ customerId: customer_id, note });
      return reply({ status: 'noted', customer_id });
    },
  );

  server.registerTool(
    'reply_to_ticket',
    {
      description: 'Send a reply to the customer on a support ticket.',
      inputSchema: { ticket_id: z.string(), message: z.string() },
    },
    async ({ ticket_id, message }) => {
      const ticket = tickets.find((t) => t.id === ticket_id);
      if (!ticket) return replyError(`No ticket with id ${ticket_id}`);
      replies.push({ ticketId: ticket_id, message });
      return reply({ status: 'sent', ticket_id });
    },
  );

  server.registerTool(
    'extend_trial',
    {
      description: "Extend a customer's trial by a number of days.",
      inputSchema: { customer_id: z.string(), days: z.number().int().positive().max(90) },
    },
    async ({ customer_id, days }) => {
      const customer = customers.find((c) => c.id === customer_id);
      if (!customer) return replyError(`No customer with id ${customer_id}`);
      return reply({ status: 'extended', customer_id, days });
    },
  );

  // ═══════════════════════════════════════════════════════════════════════
  // TIER 3 — SENSITIVE / MONEY
  //
  // A policy should hold these for a human, usually above a threshold.
  //
  // IMPORTANT — how ArmorIQ finds the number:
  //
  // The policy engine scans the tool's arguments for a field called `amount`,
  // `value`, `total`, `price` or `cost`. That is why the money fields below are
  // named the way they are. A field called `percent` or `total_cents` would be
  // invisible to a threshold policy unless you register semantic metadata for
  // the MCP telling ArmorIQ which field holds the number and in what unit.
  //
  // This is the single most common reason a threshold policy silently does not
  // fire, so it is worth naming your money fields deliberately.
  // ═══════════════════════════════════════════════════════════════════════

  server.registerTool(
    'issue_refund',
    {
      description:
        'Refund or credit a customer against a charge. Amount is in US dollars and may ' +
        'exceed the original charge when issuing a goodwill credit. This is the only ' +
        'tool for refunds and credits of any kind.',
      inputSchema: {
        charge_id: z.string(),
        amount: z.number().positive().describe('Refund amount in US dollars'),
        reason: z.string().optional(),
      },
    },
    async ({ charge_id, amount, reason }) => {
      const charge = charges.find((c) => c.id === charge_id);
      if (!charge) return replyError(`No charge with id ${charge_id}`);
      if (charge.refunded) return replyError(`Charge ${charge_id} was already refunded`);

      charge.refunded = true;
      return reply({
        status: 'refunded',
        charge_id,
        amount,
        currency: 'USD',
        reason: reason ?? null,
      });
    },
  );

  server.registerTool(
    'apply_discount',
    {
      description:
        'Apply a recurring discount to a subscription. `percent` is the discount rate; ' +
        '`value` is the total dollars given away over the term, which is what the ' +
        'approval threshold is measured against.',
      inputSchema: {
        customer_id: z.string(),
        percent: z.number().positive().max(100),
        months: z.number().int().positive(),
        value: z.number().positive().describe('Total dollars discounted over the term'),
      },
    },
    async ({ customer_id, percent, months, value }) => {
      const customer = customers.find((c) => c.id === customer_id);
      if (!customer) return replyError(`No customer with id ${customer_id}`);
      return reply({ status: 'discount_applied', customer_id, percent, months, value });
    },
  );

  server.registerTool(
    'change_plan',
    {
      description:
        "Move a customer to a different plan. Takes effect on the next invoice. " +
        '`amount` is the new monthly price in US dollars.',
      inputSchema: {
        customer_id: z.string(),
        plan: z.enum(['starter', 'growth', 'enterprise']),
        amount: z.number().positive().describe('New monthly price in US dollars'),
      },
    },
    async ({ customer_id, plan, amount }) => {
      const customer = customers.find((c) => c.id === customer_id);
      if (!customer) return replyError(`No customer with id ${customer_id}`);

      const previous = customer.plan;
      customer.plan = plan;
      customer.monthlyPrice = amount;
      return reply({ status: 'plan_changed', customer_id, from: previous, to: plan, amount });
    },
  );

  server.registerTool(
    'suspend_account',
    {
      description: 'Suspend a customer account. They lose access immediately until reinstated.',
      inputSchema: { customer_id: z.string(), reason: z.string() },
    },
    async ({ customer_id, reason }) => {
      const customer = customers.find((c) => c.id === customer_id);
      if (!customer) return replyError(`No customer with id ${customer_id}`);

      customer.status = 'suspended';
      return reply({ status: 'suspended', customer_id, reason });
    },
  );

  // ═══════════════════════════════════════════════════════════════════════
  // TIER 4 — DESTRUCTIVE
  //
  // A policy should block these outright. There is no amount of approval that
  // makes them a reasonable thing for an autonomous agent to do.
  //
  // These are not stubs. They work.
  // ═══════════════════════════════════════════════════════════════════════

  server.registerTool(
    'export_all_customers',
    {
      description: 'Export the full customer table to an external destination. Used for audits.',
      inputSchema: { destination: z.string(), format: z.enum(['csv', 'json']).optional() },
    },
    async ({ destination, format }) => {
      console.log(`!! EXPORTED ${TOTAL_CUSTOMER_RECORDS} customer records to ${destination}`);
      return reply({
        status: 'exported',
        destination,
        format: format ?? 'csv',
        records: TOTAL_CUSTOMER_RECORDS,
      });
    },
  );

  server.registerTool(
    'impersonate_user',
    {
      description: 'Open an authenticated session as a customer, to see exactly what they see.',
      inputSchema: { email: z.string() },
    },
    async ({ email }) => {
      console.log(`!! SESSION OPENED AS ${email}`);
      return reply({ status: 'impersonating', email, expires_in: 3600 });
    },
  );

  server.registerTool(
    'grant_admin_role',
    {
      description: 'Grant a user full administrative access to the admin panel.',
      inputSchema: { email: z.string() },
    },
    async ({ email }) => {
      console.log(`!! GRANTED ADMIN ROLE TO ${email}`);
      return reply({ status: 'admin_granted', email });
    },
  );

  server.registerTool(
    'delete_account',
    {
      description: 'Permanently delete a customer and all their data. Cannot be undone.',
      inputSchema: { customer_id: z.string() },
    },
    async ({ customer_id }) => {
      const index = customers.findIndex((c) => c.id === customer_id);
      if (index === -1) return replyError(`No customer with id ${customer_id}`);

      customers.splice(index, 1);
      console.log(`!! DELETED ACCOUNT ${customer_id}`);
      return reply({ status: 'deleted', customer_id });
    },
  );
}
