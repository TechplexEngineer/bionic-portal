import {
	sqliteTable,
	integer,
	real,
	text,
	unique,
	index,
	uniqueIndex,
	primaryKey
} from "drizzle-orm/sqlite-core";
import type { Reading } from "$lib/orders/types";
import { relations, sql } from "drizzle-orm";
import { createInsertSchema, createSelectSchema, createUpdateSchema } from "drizzle-zod";
import { z } from "zod/v4";

// ----------------------------------------------------------------------------
// Users table
// ----------------------------------------------------------------------------
export const user = sqliteTable("user", {
	id: text("id").primaryKey(),
	username: text("username").notNull().unique(),
	passwordHash: text("password_hash").notNull(),
	role: text("role").notNull().default("user"),
	mentorApproved: integer("mentor_approved", { mode: "boolean" }).notNull().default(true),
	// Only used for mentors; admins can always email parents.
	canEmailParents: integer("can_email_parents", { mode: "boolean" }).notNull().default(false)
});
export type User = typeof user.$inferSelect;

// ----------------------------------------------------------------------------
// Login Sessions Table
// ----------------------------------------------------------------------------
export const session = sqliteTable("session", {
	id: text("id").primaryKey(),
	userId: text("user_id")
		.notNull()
		.references(() => user.id),
	expiresAt: integer("expires_at", { mode: "timestamp" }).notNull()
});
export type Session = typeof session.$inferSelect;

export const passkey = sqliteTable("passkey", {
	id: text("id").primaryKey(),
	userId: text("user_id")
		.notNull()
		.references(() => user.id, { onDelete: "cascade" }),
	publicKey: text("public_key").notNull(),
	counter: integer("counter").notNull(),
	transports: text("transports").notNull().default("[]"),
	createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
	name: text("name").notNull()
});

export const passkeyChallenge = sqliteTable("passkey_challenge", {
	id: text("id").primaryKey(),
	challenge: text("challenge").notNull(),
	ceremony: text("ceremony").notNull(),
	userId: text("user_id"),
	expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull()
});

// ----------------------------------------------------------------------------
// Students Table
// ----------------------------------------------------------------------------

export const students = sqliteTable(
	"students",
	{
		userid: text("userid").notNull().unique(), // student email
		firstName: text("first_name").notNull(),
		lastName: text("last_name").notNull(),
		parentNames: text("parent_names"), // Comma separated
		parentEmails: text("parent_emails"), // Comma separated
		phone: text("phone"),
		parentPhone: text("parent_phone"), // Comma separated parent phone numbers
		dietaryRestrictions: text("dietary_restrictions"),
		intoleranceLevel: text("intolerance_level"), // "cannot_have" | "epi_pen" | "prefer_not"
		graduationYear: text("graduation_year"),
		tshirtSize: text("tshirt_size"),
		customFields: text("custom_fields"), // JSON string for survey expansion
		currentGrade: text("current_grade"),
		gender: text("gender"),
		dateOfBirth: text("date_of_birth"),
		hidden: integer("hidden", { mode: "boolean" }).notNull().default(false)
	},
	(table) => [unique("uniqueUserName").on(table.firstName, table.lastName)]
);
export type Student = typeof students.$inferSelect;

// ----------------------------------------------------------------------------
// Attendance Table
// ----------------------------------------------------------------------------

export const attendance = sqliteTable("attendance", {
	userid: text("userid")
		.notNull()
		.references(() => students.userid),
	timestamp: integer("timestamp", { mode: "timestamp" })
		.notNull()
		.default(sql`CURRENT_TIMESTAMP`)
});
export type Attendance = typeof attendance.$inferSelect;

// ----------------------------------------------------------------------------
// Shop Locations Table
// ----------------------------------------------------------------------------
export const shopLocations = sqliteTable("shop_locations", {
	id: text("id").primaryKey(),
	location: text("location").notNull().unique(),
	item: text("item").notNull()
});
export type ShopLocation = typeof shopLocations.$inferSelect;

export const shopLocationInsertSchema = createInsertSchema(shopLocations, {
	location: (schema) => schema.min(1).max(100),
	item: (schema) => schema.min(1).max(255)
});

// ----------------------------------------------------------------------------
// Standard Operating Procedures Table
// ----------------------------------------------------------------------------
export const sops = sqliteTable("sops", {
	id: text("id").primaryKey(),
	title: text("title").notNull(),
	content: text("content").notNull(),
	private: integer("private", { mode: "boolean" }).notNull().default(true),
	archived: integer("archived", { mode: "boolean" }).notNull().default(false),
	createdAt: integer("created_at", { mode: "timestamp" })
		.notNull()
		.default(sql`CURRENT_TIMESTAMP`),
	updatedAt: integer("updated_at", { mode: "timestamp" })
		.notNull()
		.default(sql`CURRENT_TIMESTAMP`)
});
export type Sop = typeof sops.$inferSelect;

export const studentsRelations = relations(students, ({ many }) => ({
	attendance: many(attendance),
	registrations: many(eventRegistrations)
}));

// Attendance to Students relation
export const attendanceRelations = relations(attendance, ({ one }) => ({
	student: one(students, {
		fields: [attendance.userid],
		references: [students.userid]
	})
}));

// ----------------------------------------------------------------------------
// Competition Events Table
// ----------------------------------------------------------------------------
export interface EventData {
	name: string;
	startDate: string; // ISO string
	endDate: string; // ISO string
	location: string;
	isOvernight: boolean;
	departureTime: string; // ISO string or time string
	returnTime: string; // ISO string or time string
	description?: string;
	hotelAddress?: string;
	permissionFormUrl?: string;
	cost: number;
	registrationDueDate?: string; // ISO string
	studentsPerRoom: number;
	mentorsPerRoom: number;
	needsCarpool?: boolean;
}

export const events = sqliteTable("events", {
	id: text("id").primaryKey(),
	data: text("data", { mode: "json" }).$type<EventData>().notNull()
});
export type Events = typeof events.$inferSelect;

export const eventInsertSchema = createInsertSchema(events, {
	data: () =>
		z.object({
			name: z.string().min(1),
			startDate: z.string().refine((date) => !isNaN(Date.parse(date)), {
				message: "Invalid date format"
			}),
			endDate: z.string().refine((date) => !isNaN(Date.parse(date)), {
				message: "Invalid date format"
			}),
			location: z.string().min(1),
			isOvernight: z.boolean().default(false),
			departureTime: z.string().optional(),
			returnTime: z.string().optional(),
			description: z.string().optional(),
			hotelAddress: z.string().optional(),
			permissionFormUrl: z.string().optional(),
			cost: z.number().min(0),
			registrationDueDate: z
				.string()
				.refine((date) => !isNaN(Date.parse(date)), {
					message: "Invalid date format"
				})
				.optional(),
			studentsPerRoom: z.number().min(1).default(4),
			mentorsPerRoom: z.number().min(1).default(2),
			needsCarpool: z.boolean().default(false)
		}) as any
});
export type EventInsert = z.infer<typeof eventInsertSchema>;

// ----------------------------------------------------------------------------
// Event Forms Table
// ----------------------------------------------------------------------------
export const eventForms = sqliteTable("event_forms", {
	id: text("id").primaryKey(),
	eventId: text("event_id")
		.notNull()
		.references(() => events.id),
	name: text("name").notNull(),
	basePdfKey: text("base_pdf_key").notNull(),
	definition: text("definition", { mode: "json" }).notNull()
});
export type EventForm = typeof eventForms.$inferSelect;

// Forms published independently of event registration. Assignment rows store each student's work.
export const standaloneForms = sqliteTable("standalone_forms", {
	id: text("id").primaryKey(),
	name: text("name").notNull(),
	basePdfKey: text("base_pdf_key").notNull(),
	definition: text("definition", { mode: "json" }).notNull(),
	status: text("status").notNull().default("draft")
});
export type StandaloneForm = typeof standaloneForms.$inferSelect;

export const standaloneFormAssignments = sqliteTable(
	"standalone_form_assignments",
	{
		id: text("id").primaryKey(),
		formId: text("form_id")
			.notNull()
			.references(() => standaloneForms.id, { onDelete: "cascade" }),
		studentId: text("student_id")
			.notNull()
			.references(() => students.userid, { onDelete: "cascade" }),
		studentValues: text("student_values", { mode: "json" }).notNull().default({}),
		parentValues: text("parent_values", { mode: "json" }).notNull().default({}),
		studentSubmittedAt: integer("student_submitted_at", { mode: "timestamp" }),
		parentRequired: integer("parent_required", { mode: "boolean" }),
		parentCompletedAt: integer("parent_completed_at", { mode: "timestamp" }),
		signedPdfKey: text("signed_pdf_key")
	},
	(table) => [unique("standalone_form_assignment_unique").on(table.formId, table.studentId)]
);
export type StandaloneFormAssignment = typeof standaloneFormAssignments.$inferSelect;

export const standaloneFormsRelations = relations(standaloneForms, ({ many }) => ({
	assignments: many(standaloneFormAssignments)
}));

export const standaloneFormAssignmentsRelations = relations(
	standaloneFormAssignments,
	({ one }) => ({
		form: one(standaloneForms, {
			fields: [standaloneFormAssignments.formId],
			references: [standaloneForms.id]
		}),
		student: one(students, {
			fields: [standaloneFormAssignments.studentId],
			references: [students.userid]
		})
	})
);

// ----------------------------------------------------------------------------
// Event Registrations Table
// ----------------------------------------------------------------------------
export const eventRegistrations = sqliteTable("event_registrations", {
	id: text("id").primaryKey(),
	studentId: text("student_id")
		.notNull()
		.references(() => students.userid),
	eventId: text("event_id")
		.notNull()
		.references(() => events.id),
	paid: integer("paid", { mode: "boolean" }).notNull().default(false),
	formCompleted: integer("form_completed", { mode: "boolean" }).notNull().default(false),
	invoiceId: text("invoice_id"), // QuickBooks invoice ID
	invoicePaymentLink: text("invoice_payment_link") // QuickBooks invoice payment link
});

// One row per completed event form. The signed PDF and field values are kept
// in R2/D1 respectively so an admin can audit and export each submission.
export const eventFormSubmissions = sqliteTable(
	"event_form_submissions",
	{
		id: text("id").primaryKey(),
		registrationId: text("registration_id")
			.notNull()
			.references(() => eventRegistrations.id),
		eventFormId: text("event_form_id")
			.notNull()
			.references(() => eventForms.id),
		signedPdfKey: text("signed_pdf_key"),
		values: text("values", { mode: "json" }).notNull().default({}),
		studentValues: text("student_values", { mode: "json" }).notNull().default({}),
		parentValues: text("parent_values", { mode: "json" }).notNull().default({}),
		studentCompleted: integer("student_completed", { mode: "boolean" }).notNull().default(false),
		parentCompleted: integer("parent_completed", { mode: "boolean" }).notNull().default(false),
		completedAt: integer("completed_at", { mode: "timestamp" })
			.notNull()
			.default(sql`CURRENT_TIMESTAMP`),
		parentCompletedAt: integer("parent_completed_at", { mode: "timestamp" })
	},
	(table) => [unique("event_form_submission_unique").on(table.registrationId, table.eventFormId)]
);

export const eventRegistrationsRelations = relations(eventRegistrations, ({ one }) => ({
	student: one(students, {
		fields: [eventRegistrations.studentId],
		references: [students.userid]
	}),
	event: one(events, {
		fields: [eventRegistrations.eventId],
		references: [events.id]
	})
}));

export const eventFormsRelations = relations(eventForms, ({ one, many }) => ({
	event: one(events, { fields: [eventForms.eventId], references: [events.id] }),
	submissions: many(eventFormSubmissions)
}));

export const eventFormSubmissionsRelations = relations(eventFormSubmissions, ({ one }) => ({
	registration: one(eventRegistrations, {
		fields: [eventFormSubmissions.registrationId],
		references: [eventRegistrations.id]
	}),
	eventForm: one(eventForms, {
		fields: [eventFormSubmissions.eventFormId],
		references: [eventForms.id]
	})
}));

// One expiring invitation per parent/form workflow attempt. The token itself is never stored.
export const parentFormInvites = sqliteTable("parent_form_invites", {
	id: text("id").primaryKey(),
	submissionId: text("submission_id")
		.notNull()
		.references(() => eventFormSubmissions.id),
	email: text("email").notNull(),
	code: text("code").notNull().unique(),
	expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
	consumedAt: integer("consumed_at", { mode: "timestamp_ms" }),
	createdAt: integer("created_at", { mode: "timestamp_ms" })
		.notNull()
		.default(sql`CURRENT_TIMESTAMP`)
});

export const parentFormInvitesRelations = relations(parentFormInvites, ({ one }) => ({
	submission: one(eventFormSubmissions, {
		fields: [parentFormInvites.submissionId],
		references: [eventFormSubmissions.id]
	})
}));

// ----------------------------------------------------------------------------
// Hotel Rooms Table
// ----------------------------------------------------------------------------
export const hotelRooms = sqliteTable("hotel_rooms", {
	id: text("id").primaryKey(),
	eventId: text("event_id")
		.notNull()
		.references(() => events.id),
	roomName: text("room_name").notNull(),
	gender: text("gender") // "Boys", "Girls", "Mentors", etc.
});

export const hotelRoomsRelations = relations(hotelRooms, ({ one, many }) => ({
	event: one(events, {
		fields: [hotelRooms.eventId],
		references: [events.id]
	}),
	assignments: many(roomAssignments)
}));

// ----------------------------------------------------------------------------
// Room Assignments Table
// ----------------------------------------------------------------------------
export const roomAssignments = sqliteTable("room_assignments", {
	id: text("id").primaryKey(),
	roomId: text("room_id")
		.notNull()
		.references(() => hotelRooms.id),
	studentId: text("student_id").references(() => students.userid),
	userId: text("user_id").references(() => user.id)
});

export const roomAssignmentsRelations = relations(roomAssignments, ({ one }) => ({
	room: one(hotelRooms, {
		fields: [roomAssignments.roomId],
		references: [hotelRooms.id]
	}),
	student: one(students, {
		fields: [roomAssignments.studentId],
		references: [students.userid]
	}),
	user: one(user, {
		fields: [roomAssignments.userId],
		references: [user.id]
	})
}));

// ----------------------------------------------------------------------------
// Carpool Spots Table
// ----------------------------------------------------------------------------
export const carpoolSpots = sqliteTable(
	"carpool_spots",
	{
		id: text("id").primaryKey(),
		eventId: text("event_id")
			.notNull()
			.references(() => events.id),
		mentorId: text("mentor_id")
			.notNull()
			.references(() => user.id),
		capacity: integer("capacity").notNull(),
		driverName: text("driver_name").notNull()
	},
	(table) => [unique("carpool_spot_unique").on(table.eventId, table.mentorId)]
);

export const carpoolSpotsRelations = relations(carpoolSpots, ({ one, many }) => ({
	event: one(events, {
		fields: [carpoolSpots.eventId],
		references: [events.id]
	}),
	mentor: one(user, {
		fields: [carpoolSpots.mentorId],
		references: [user.id]
	}),
	assignments: many(carpoolAssignments)
}));

// ----------------------------------------------------------------------------
// Carpool Assignments Table
// ----------------------------------------------------------------------------
export const carpoolAssignments = sqliteTable("carpool_assignments", {
	id: text("id").primaryKey(),
	carpoolSpotId: text("carpool_spot_id")
		.notNull()
		.references(() => carpoolSpots.id),
	studentId: text("student_id")
		.notNull()
		.references(() => students.userid)
});

export const carpoolAssignmentsRelations = relations(carpoolAssignments, ({ one }) => ({
	carpoolSpot: one(carpoolSpots, {
		fields: [carpoolAssignments.carpoolSpotId],
		references: [carpoolSpots.id]
	}),
	student: one(students, {
		fields: [carpoolAssignments.studentId],
		references: [students.userid]
	})
}));

// ----------------------------------------------------------------------------
// Magic Codes Table
// ----------------------------------------------------------------------------
export const magicCodes = sqliteTable("magic_codes", {
	email: text("email").primaryKey(),
	code: text("code").notNull(),
	expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull()
});

// ----------------------------------------------------------------------------
// KV Store Table (for tokens, etc.)
// ----------------------------------------------------------------------------
export const kvStore = sqliteTable("kv_store", {
	key: text("key").primaryKey(),
	value: text("value").notNull(),
	updatedAt: integer("updated_at", { mode: "timestamp" })
		.notNull()
		.default(sql`CURRENT_TIMESTAMP`)
});

// ----------------------------------------------------------------------------
// Parent Student Links Table
// ----------------------------------------------------------------------------
export const parentStudentLinks = sqliteTable(
	"parent_student_links",
	{
		parentId: text("parent_id")
			.notNull()
			.references(() => user.id),
		studentId: text("student_id")
			.notNull()
			.references(() => students.userid) // student email
	},
	(table) => [unique("parent_student_unique").on(table.parentId, table.studentId)]
);

export const parentStudentLinksRelations = relations(parentStudentLinks, ({ one }) => ({
	parent: one(user, {
		fields: [parentStudentLinks.parentId],
		references: [user.id]
	}),
	student: one(students, {
		fields: [parentStudentLinks.studentId],
		references: [students.userid]
	})
}));

// ----------------------------------------------------------------------------
// Pending Parent Student Links Table
// ----------------------------------------------------------------------------
export const pendingParentStudentLinks = sqliteTable(
	"pending_parent_student_links",
	{
		parentId: text("parent_id")
			.notNull()
			.references(() => user.id),
		studentEmail: text("student_email").notNull()
	},
	(table) => [unique("pending_parent_student_unique").on(table.parentId, table.studentEmail)]
);

// ----------------------------------------------------------------------------
// Parent Profiles Table
// ----------------------------------------------------------------------------
export const parentProfiles = sqliteTable("parent_profiles", {
	userId: text("user_id")
		.primaryKey()
		.references(() => user.id),
	firstName: text("first_name"),
	lastName: text("last_name"),
	email: text("email"),
	phone: text("phone"),
	educationLevel: text("education_level"),
	degree: text("degree"),
	jobTitle: text("job_title")
});
export type ParentProfile = typeof parentProfiles.$inferSelect;

// ----------------------------------------------------------------------------
// Mentor Profiles Table
// ----------------------------------------------------------------------------
export const mentorProfiles = sqliteTable("mentor_profiles", {
	userId: text("user_id")
		.primaryKey()
		.references(() => user.id),
	firstName: text("first_name").notNull(),
	lastName: text("last_name").notNull(),
	phone: text("phone").notNull(),
	company: text("company").notNull(),
	tshirtSize: text("tshirt_size").notNull(),
	firstAlumni: text("first_alumni").notNull()
});
export type MentorProfile = typeof mentorProfiles.$inferSelect;

// ----------------------------------------------------------------------------
// Orders
// ----------------------------------------------------------------------------
export const orderVendors = sqliteTable(
	"order_vendors",
	{
		id: text("id")
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		name: text("name").notNull(),
		nameKey: text("name_key").notNull(),
		emailSources: text("email_sources").notNull().default(""),
		/** Every email from `emailSources` is this vendor's, whatever name is read in it. */
		senderDecides: integer("sender_decides", { mode: "boolean" }).notNull().default(false),
		instructions: text("instructions").notNull().default(""),
		changedBy: text("changed_by"),
		changedAt: integer("changed_at", { mode: "timestamp_ms" }),
		createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull()
	},
	(table) => [uniqueIndex("order_vendors_name_key_unique").on(table.nameKey)]
);

export const orders = sqliteTable(
	"orders",
	{
		id: text("id")
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		vendorId: text("vendor_id")
			.notNull()
			.references(() => orderVendors.id),
		orderNumber: text("order_number"),
		orderKey: text("order_key"), // `<vendorKey>/<numberKey>`
		/** The team's own number, which can come back later; never the only proof of an order. */
		poNumber: text("po_number"),
		orderDate: text("order_date"), // YYYY-MM-DD
		status: text("status").notNull().default("Placed"), // Placed | Shipped | Delivered
		arrivedBy: text("arrived_by"),
		shippingCents: integer("shipping_cents"),
		taxCents: integer("tax_cents"),
		discountCents: integer("discount_cents"),
		totalCents: integer("total_cents"),
		version: integer("version").notNull().default(0), // goes up with every write from an email
		createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
		updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull()
	},
	(table) => [
		uniqueIndex("orders_order_key_unique").on(table.orderKey),
		index("orders_order_date_idx").on(table.orderDate)
	]
);

export const orderItems = sqliteTable(
	"order_items",
	{
		id: text("id")
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		orderId: text("order_id")
			.notNull()
			.references(() => orders.id, { onDelete: "cascade" }),
		position: integer("position").notNull(),
		name: text("name").notNull(),
		sku: text("sku").notNull().default(""),
		qty: integer("qty").notNull(),
		unitCents: real("unit_cents") // cents, may be fractional
	},
	(table) => [index("order_items_order_id_idx").on(table.orderId)]
);

export const orderParcels = sqliteTable(
	"order_parcels",
	{
		id: text("id")
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		orderId: text("order_id")
			.notNull()
			.references(() => orders.id, { onDelete: "cascade" }),
		carrier: text("carrier").notNull().default(""),
		trackingNumber: text("tracking_number").notNull(),
		trackingKey: text("tracking_key").notNull(),
		easypostId: text("easypost_id"),
		publicUrl: text("public_url"),
		status: text("status").notNull().default("unknown"),
		estDelivery: text("est_delivery"), // YYYY-MM-DD
		deliveredOn: text("delivered_on"), // YYYY-MM-DD
		carrierUpdatedAt: integer("carrier_updated_at", { mode: "timestamp_ms" }),
		registerAttempts: integer("register_attempts").notNull().default(0),
		createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull()
	},
	(table) => [
		uniqueIndex("order_parcels_order_tracking_unique").on(table.orderId, table.trackingKey),
		index("order_parcels_easypost_id_idx").on(table.easypostId),
		index("order_parcels_tracking_key_idx").on(table.trackingKey)
	]
);

export const orderEmails = sqliteTable(
	"order_emails",
	{
		id: text("id")
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		gmailId: text("gmail_id").notNull(),
		fromAddress: text("from_address").notNull(),
		subject: text("subject").notNull(),
		receivedAt: integer("received_at", { mode: "timestamp_ms" }).notNull(),
		bodyText: text("body_text").notNull(),
		status: text("status").notNull().default("New"),
		reason: text("reason").notNull().default(""),
		result: text("result").notNull().default(""),
		readings: text("readings", { mode: "json" }).$type<Reading[]>().notNull().default([]),
		/** What the AI read, kept when a person corrects `readings`. */
		aiReadings: text("ai_readings", { mode: "json" }).$type<Reading[]>(),
		vendorId: text("vendor_id"),
		attempts: integer("attempts").notNull().default(0),
		claimedAt: integer("claimed_at", { mode: "timestamp_ms" }),
		reviewedBy: text("reviewed_by"),
		/** When an admin last saved it; the latest decision about an order wins. */
		reviewedAt: integer("reviewed_at", { mode: "timestamp_ms" }),
		version: integer("version").notNull().default(1),
		createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull()
	},
	(table) => [
		uniqueIndex("order_emails_gmail_id_unique").on(table.gmailId),
		index("order_emails_status_received_idx").on(table.status, table.receivedAt)
	]
);

export const orderEmailAttachments = sqliteTable("order_email_attachments", {
	id: text("id")
		.primaryKey()
		.$defaultFn(() => crypto.randomUUID()),
	emailId: text("email_id")
		.notNull()
		.references(() => orderEmails.id, { onDelete: "cascade" }),
	filename: text("filename").notNull(),
	contentType: text("content_type").notNull(),
	size: integer("size").notNull(),
	r2Key: text("r2_key").notNull(),
	text: text("text")
});

export const orderEmailLinks = sqliteTable(
	"order_email_links",
	{
		emailId: text("email_id")
			.notNull()
			.references(() => orderEmails.id, { onDelete: "cascade" }),
		orderId: text("order_id")
			.notNull()
			.references(() => orders.id, { onDelete: "cascade" }),
		did: text("did").notNull(),
		applied: integer("applied", { mode: "boolean" }).notNull().default(true)
	},
	(table) => [
		primaryKey({ columns: [table.emailId, table.orderId] }),
		index("order_email_links_order_id_idx").on(table.orderId)
	]
);

export const partRequests = sqliteTable("part_requests", {
	id: text("id")
		.primaryKey()
		.$defaultFn(() => crypto.randomUUID()),
	item: text("item").notNull(),
	qty: integer("qty").notNull(),
	vendor: text("vendor").notNull().default(""),
	part: text("part").notNull().default(""),
	url: text("url").notNull().default(""),
	notes: text("notes").notNull().default(""),
	requestedBy: text("requested_by").references(() => user.id, { onDelete: "set null" }),
	requestedByName: text("requested_by_name").notNull(),
	createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
	removedAt: integer("removed_at", { mode: "timestamp_ms" }),
	markedBy: text("marked_by"),
	markedAt: integer("marked_at", { mode: "timestamp_ms" }),
	confirmedLine: text("confirmed_line"),
	rejectedLines: text("rejected_lines", { mode: "json" }).$type<string[]>().notNull().default([])
});

// ----------------------------------------------------------------------------
// Inventory. Ordered parts are worked out from the orders; an item is stored once a person adds,
// counts, edits or merges it.
// ----------------------------------------------------------------------------
export const inventoryItems = sqliteTable("inventory_items", {
	id: text("id")
		.primaryKey()
		.$defaultFn(() => crypto.randomUUID()),
	name: text("name").notNull(),
	partNumber: text("part_number").notNull().default(""),
	location: text("location").notNull().default(""),
	notes: text("notes").notNull().default(""),
	/** Has stock that no order explains. */
	byHand: integer("by_hand", { mode: "boolean" }).notNull().default(false),
	/** On hand = baseQty + what was received by now - baseReceived. */
	baseQty: integer("base_qty").notNull().default(0),
	baseDay: text("base_day"), // YYYY-MM-DD; orders from long before it add nothing
	baseReceived: integer("base_received").notNull().default(0),
	countedAt: integer("counted_at", { mode: "timestamp_ms" }),
	countedBy: text("counted_by"),
	removedAt: integer("removed_at", { mode: "timestamp_ms" }),
	version: integer("version").notNull().default(0),
	createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull()
});

/** Which item a vendor's part belongs to. Order lines come and go, so it names the part instead. */
export const inventoryParts = sqliteTable(
	"inventory_parts",
	{
		vendorId: text("vendor_id")
			.notNull()
			.references(() => orderVendors.id, { onDelete: "cascade" }),
		partKey: text("part_key").notNull(), // `itemKey` of the order line
		itemId: text("item_id")
			.notNull()
			.references(() => inventoryItems.id, { onDelete: "cascade" }),
		name: text("name").notNull(),
		sku: text("sku").notNull().default("")
	},
	(table) => [
		primaryKey({ columns: [table.vendorId, table.partKey] }),
		index("inventory_parts_item_id_idx").on(table.itemId)
	]
);

export const inventoryLog = sqliteTable(
	"inventory_log",
	{
		id: text("id")
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		itemId: text("item_id")
			.notNull()
			.references(() => inventoryItems.id, { onDelete: "cascade" }),
		did: text("did").notNull(),
		note: text("note").notNull().default(""),
		by: text("by").notNull(),
		createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull()
	},
	(table) => [index("inventory_log_item_id_idx").on(table.itemId)]
);

/** The yearly counts; the one without `finishedAt` is going on now. */
export const inventoryCounts = sqliteTable("inventory_counts", {
	id: text("id")
		.primaryKey()
		.$defaultFn(() => crypto.randomUUID()),
	startedAt: integer("started_at", { mode: "timestamp_ms" }).notNull(),
	startedBy: text("started_by").notNull(),
	finishedAt: integer("finished_at", { mode: "timestamp_ms" }),
	finishedBy: text("finished_by")
});

// ----------------------------------------------------------------------------
// Emails to parents
// ----------------------------------------------------------------------------
export const emailMessages = sqliteTable("email_messages", {
	id: text("id").primaryKey(),
	subject: text("subject").notNull(),
	bodyHtml: text("body_html").notNull(), // cleaned, without the tracking pixel
	fromEmail: text("from_email").notNull(),
	sentByUserId: text("sent_by_user_id").references(() => user.id, { onDelete: "set null" }),
	sentByEmail: text("sent_by_email").notNull(), // kept when the user is deleted
	status: text("status", { enum: ["pending", "sent", "failed"] })
		.notNull()
		.default("pending"),
	error: text("error"),
	createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
	sentAt: integer("sent_at", { mode: "timestamp_ms" })
});
export type EmailMessage = typeof emailMessages.$inferSelect;

export const emailRecipients = sqliteTable(
	"email_recipients",
	{
		id: text("id").primaryKey(),
		messageId: text("message_id")
			.notNull()
			.references(() => emailMessages.id, { onDelete: "cascade" }),
		email: text("email").notNull(),
		name: text("name"),
		studentNames: text("student_names"), // copied when the message is sent
		source: text("source", { enum: ["parent", "additional"] }).notNull(),
		openToken: text("open_token").notNull().unique(),
		firstOpenedAt: integer("first_opened_at", { mode: "timestamp_ms" }),
		lastOpenedAt: integer("last_opened_at", { mode: "timestamp_ms" }),
		openCount: integer("open_count").notNull().default(0)
	},
	(table) => [unique("email_recipient_unique").on(table.messageId, table.email)]
);
export type EmailRecipient = typeof emailRecipients.$inferSelect;
