import type { OrderInput } from "./requests";
import type { Part } from "./search";
import { compactKey } from "./text";

/** The mockup's 20 parts and 10 orders (today is 2026-12-18), shared by the tests. */
export const FIXTURE_TODAY = "2026-12-18";

const PARTS: Record<string, [string, string, string]> = {
	g20: ['20T 20DP spur gear, 1/2" hex bore', "WCP-S020", "West Coast Products"],
	g60: ['60T 20DP spur gear, 1/2" hex bore', "WCP-S060", "West Coast Products"],
	g84: ["84T 20DP aluminum gear, bearing bore", "am-S084", "AndyMark"],
	pin: ["14T 20DP steel pinion gear, 8mm key", "am-S014", "AndyMark"],
	g32: ["32T 32DP gear, 5mm hex bore", "REV-S032", "REV Robotics"],
	bh: ['1/2" hex flanged bearing (10 pack)', "am-S110", "AndyMark"],
	br: ['1.125" OD round flanged bearing', "WCP-S112", "West Coast Products"],
	hex: ['1/2" hex shaft, 36" 7075 aluminum', "WCP-S036", "West Coast Products"],
	krk: ["Kraken X60 brushless motor", "WCP-S060K", "West Coast Products"],
	neo: ["NEO Vortex brushless motor", "REV-S652", "REV Robotics"],
	flex: ["SPARK Flex motor controller", "REV-S159", "REV Robotics"],
	belt: ["HTD 5mm timing belt, 70T x 15mm", "am-S070", "AndyMark"],
	whl: ['4" compliant wheel, 45A durometer', "am-S045", "AndyMark"],
	scr: ['10-32 x 1/2" socket head screw (100 pack)', "MC-S1032", "McMaster-Carr"],
	nut: ["10-32 nylon-insert locknut (100 pack)", "MC-S1033", "McMaster-Carr"],
	pc: ['1/4" polycarbonate sheet, 24" x 48"', "MC-S2448", "McMaster-Carr"],
	wago: ["Wago 221 lever connector, 3-port (50 pack)", "AMZ-S221", "Amazon"],
	wire: ["12 AWG silicone wire, red and black, 25 ft", "AMZ-S012", "Amazon"],
	can: ["CANcoder magnetic encoder", "CTR-S002", "CTR Electronics"],
	jst: ["JST PH 4-pin connector kit", "DK-S004", "DigiKey"]
};

// id, vendor, date, order number, [part, qty, dollars each], newest first
const RAW: [string, string, string, string, [string, number, number][]][] = [
	[
		"o1",
		"McMaster-Carr",
		"2026-12-17",
		"S-1017",
		[
			["scr", 2, 14.2],
			["nut", 2, 6.85],
			["pc", 1, 68.4]
		]
	],
	[
		"o2",
		"West Coast Products",
		"2026-12-14",
		"S-1016",
		[
			["g20", 4, 13.99],
			["g60", 2, 21.99],
			["br", 8, 4.99],
			["hex", 2, 24.99]
		]
	],
	[
		"o3",
		"REV Robotics",
		"2026-12-11",
		"S-1015",
		[
			["neo", 2, 90],
			["flex", 2, 90]
		]
	],
	["o4", "DigiKey", "2026-12-02", "S-1014", [["jst", 1, 18.75]]],
	[
		"o5",
		"AndyMark",
		"2026-11-16",
		"S-1013",
		[
			["pin", 4, 12],
			["bh", 2, 32],
			["whl", 6, 13]
		]
	],
	[
		"o6",
		"Amazon",
		"2026-11-08",
		"S-1012",
		[
			["wago", 1, 24.99],
			["wire", 2, 19.99]
		]
	],
	[
		"o7",
		"West Coast Products",
		"2026-10-14",
		"S-1011",
		[
			["krk", 4, 217.99],
			["g20", 2, 13.99]
		]
	],
	["o8", "CTR Electronics", "2026-09-22", "S-1010", [["can", 4, 89.99]]],
	[
		"o9",
		"AndyMark",
		"2026-02-09",
		"S-1009",
		[
			["g84", 2, 38],
			["belt", 4, 15],
			["bh", 1, 32]
		]
	],
	[
		"o10",
		"REV Robotics",
		"2026-01-20",
		"S-1008",
		[
			["g32", 4, 9.5],
			["neo", 1, 90]
		]
	]
];

export const FIXTURE_ORDERS: OrderInput[] = RAW.map(([id, vendor, date, orderNumber, lines]) => ({
	id,
	vendor,
	orderNumber,
	date,
	lines: lines.map(([k, qty]) => {
		const [name, sku] = PARTS[k];
		return { key: compactKey(sku) || compactKey(name), name, sku, qty };
	})
}));

export const FIXTURE_PARTS: Part[] = Object.entries(PARTS).map(([k, [name, sku, vendor]]) => ({
	key: compactKey(sku),
	name,
	sku,
	vendor,
	purchases: RAW.flatMap(([orderId, , date, , lines]) =>
		lines
			.filter(([p]) => p === k)
			.map(([, qty, dollars]) => ({ orderId, date, qty, unitCents: Math.round(dollars * 100) }))
	)
}));
