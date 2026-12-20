export type OrderStatus = "Placed" | "Shipped" | "Delivered";
export type ShownStatus = OrderStatus | "Unknown";
export type EmailStatus =
	"New" | "Needs review" | "Couldn’t read" | "Read" | "Corrected" | "Reviewed" | "Not an order";
export type ReadingItem = {
	name: string;
	sku: string;
	qty: number | null;
	unitCents: number | null;
	flag: string;
};
export type Reading = {
	type: "order" | "shipping" | "none";
	vendor: string;
	orderNumber: string;
	orderDate: string | null;
	items: ReadingItem[];
	shippingCents: number | null;
	taxCents: number | null;
	discountCents: number | null;
	totalCents: number | null;
	parcels: { carrier: string; trackingNumber: string }[];
	delivered: boolean;
};
