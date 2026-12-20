-- Demo orders, emails and requests from the approved mockup, for the LOCAL database only:
--   npm run db:seed:orders
-- People are made up and addresses are example.com. Safe to run again; it replaces its own rows.
PRAGMA defer_foreign_keys = ON;
DELETE FROM part_requests WHERE id LIKE 'demo-%';
DELETE FROM order_emails WHERE id LIKE 'demo-%';
DELETE FROM orders WHERE id LIKE 'demo-%';
DELETE FROM order_vendors WHERE id LIKE 'demo-%';
DELETE FROM students WHERE userid LIKE 'demo-%';
DELETE FROM mentor_profiles WHERE user_id LIKE 'demo-%';
DELETE FROM user WHERE id LIKE 'demo-%';
INSERT INTO user (id, username, password_hash, role) VALUES
	('demo-jordan', 'demo-jordan@example.com', 'MAGIC_LINK_ONLY', 'admin'),
	('demo-alex', 'demo-alex@example.com', 'MAGIC_LINK_ONLY', 'user'),
	('demo-sam', 'demo-sam@example.com', 'MAGIC_LINK_ONLY', 'user');
INSERT INTO students (userid, first_name, last_name) VALUES
	('demo-alex@example.com', 'Alex', 'Chen'),
	('demo-sam@example.com', 'Sam', 'Rivera');
INSERT INTO mentor_profiles (user_id, first_name, last_name, phone, company, tshirt_size, first_alumni) VALUES
	('demo-jordan', 'Jordan', 'Lee', '555-0100', 'Example Co', 'M', 'no');
INSERT INTO order_vendors (id, name, name_key, email_sources, instructions, changed_by, changed_at, created_at) VALUES
	('demo-am', 'AndyMark', 'andymark', 'am.example.com', '', NULL, NULL, 1767286800000),
	('demo-wcp', 'West Coast Products', 'westcoastproducts', 'wcp.example.com', 'The part number starts with WCP- and is printed under the item name.', 'Alex Chen', 1793638800000, 1767286800000),
	('demo-mc', 'McMaster-Carr', 'mcmastercarr', 'mc.example.com', 'Prices are per package. Use the number of packages as the quantity, not the number of pieces.', 'Jordan Lee', 1792515600000, 1767286800000),
	('demo-rev', 'REV Robotics', 'revrobotics', 'rev.example.com', '', NULL, NULL, 1767286800000),
	('demo-amz', 'Amazon', 'amazon', 'amz.example.com', 'One email can cover several orders. Make a separate order for each order number.', 'Alex Chen', 1794243600000, 1767286800000),
	('demo-ctr', 'CTR Electronics', 'ctrelectronics', 'ctr.example.com', '', NULL, NULL, 1767286800000),
	('demo-dk', 'DigiKey', 'digikey', 'dk.example.com', '', NULL, NULL, 1767286800000);
INSERT INTO orders (id, vendor_id, order_number, order_key, order_date, status, shipping_cents, tax_cents, total_cents, created_at, updated_at) VALUES
	('demo-o1', 'demo-mc', 'S-1017', 'mcmastercarr/s1017', '2026-12-17', 'Placed', 0, 0, 11050, 1797526800000, 1797526800000),
	('demo-o2', 'demo-wcp', 'S-1016', 'westcoastproducts/s1016', '2026-12-14', 'Shipped', 0, 0, 18984, 1797267600000, 1797267600000),
	('demo-o3', 'demo-rev', 'S-1015', 'revrobotics/s1015', '2026-12-11', 'Shipped', 0, 0, 36000, 1797008400000, 1797008400000),
	('demo-o4', 'demo-dk', 'S-1014', 'digikey/s1014', '2026-12-02', 'Placed', 0, 0, 1875, 1796230800000, 1796230800000),
	('demo-o5', 'demo-am', 'S-1013', 'andymark/s1013', '2026-11-16', 'Delivered', 0, 0, 19000, 1794848400000, 1794848400000),
	('demo-o6', 'demo-amz', 'S-1012', 'amazon/s1012', '2026-11-08', 'Delivered', 0, 0, 6497, 1794157200000, 1794157200000),
	('demo-o7', 'demo-wcp', 'S-1011', 'westcoastproducts/s1011', '2026-10-14', 'Delivered', 0, 0, 89994, 1791997200000, 1791997200000),
	('demo-o8', 'demo-ctr', 'S-1010', 'ctrelectronics/s1010', '2026-09-22', 'Delivered', 0, 0, 35996, 1790096400000, 1790096400000),
	('demo-o9', 'demo-am', 'S-1009', 'andymark/s1009', '2026-02-09', 'Delivered', 0, 0, 16800, 1770656400000, 1770656400000),
	('demo-o10', 'demo-rev', 'S-1008', 'revrobotics/s1008', '2026-01-20', 'Delivered', 0, 0, 12800, 1768928400000, 1768928400000);
INSERT INTO order_items (id, order_id, position, name, sku, qty, unit_cents) VALUES
	('demo-o1-0', 'demo-o1', 0, '10-32 x 1/2" socket head screw (100 pack)', 'MC-S1032', 2, 1420),
	('demo-o1-1', 'demo-o1', 1, '10-32 nylon-insert locknut (100 pack)', 'MC-S1033', 2, 685),
	('demo-o1-2', 'demo-o1', 2, '1/4" polycarbonate sheet, 24" x 48"', 'MC-S2448', 1, 6840),
	('demo-o2-0', 'demo-o2', 0, '20T 20DP spur gear, 1/2" hex bore', 'WCP-S020', 4, 1399),
	('demo-o2-1', 'demo-o2', 1, '60T 20DP spur gear, 1/2" hex bore', 'WCP-S060', 2, 2199),
	('demo-o2-2', 'demo-o2', 2, '1.125" OD round flanged bearing', 'WCP-S112', 8, 499),
	('demo-o2-3', 'demo-o2', 3, '1/2" hex shaft, 36" 7075 aluminum', 'WCP-S036', 2, 2499),
	('demo-o3-0', 'demo-o3', 0, 'NEO Vortex brushless motor', 'REV-S652', 2, 9000),
	('demo-o3-1', 'demo-o3', 1, 'SPARK Flex motor controller', 'REV-S159', 2, 9000),
	('demo-o4-0', 'demo-o4', 0, 'JST PH 4-pin connector kit', 'DK-S004', 1, 1875),
	('demo-o5-0', 'demo-o5', 0, '14T 20DP steel pinion gear, 8mm key', 'am-S014', 4, 1200),
	('demo-o5-1', 'demo-o5', 1, '1/2" hex flanged bearing (10 pack)', 'am-S110', 2, 3200),
	('demo-o5-2', 'demo-o5', 2, '4" compliant wheel, 45A durometer', 'am-S045', 6, 1300),
	('demo-o6-0', 'demo-o6', 0, 'Wago 221 lever connector, 3-port (50 pack)', 'AMZ-S221', 1, 2499),
	('demo-o6-1', 'demo-o6', 1, '12 AWG silicone wire, red and black, 25 ft', 'AMZ-S012', 2, 1999),
	('demo-o7-0', 'demo-o7', 0, 'Kraken X60 brushless motor', 'WCP-S060K', 4, 21799),
	('demo-o7-1', 'demo-o7', 1, '20T 20DP spur gear, 1/2" hex bore', 'WCP-S020', 2, 1399),
	('demo-o8-0', 'demo-o8', 0, 'CANcoder magnetic encoder', 'CTR-S002', 4, 8999),
	('demo-o9-0', 'demo-o9', 0, '84T 20DP aluminum gear, bearing bore', 'am-S084', 2, 3800),
	('demo-o9-1', 'demo-o9', 1, 'HTD 5mm timing belt, 70T x 15mm', 'am-S070', 4, 1500);
INSERT INTO order_items (id, order_id, position, name, sku, qty, unit_cents) VALUES
	('demo-o9-2', 'demo-o9', 2, '1/2" hex flanged bearing (10 pack)', 'am-S110', 1, 3200),
	('demo-o10-0', 'demo-o10', 0, '32T 32DP gear, 5mm hex bore', 'REV-S032', 4, 950),
	('demo-o10-1', 'demo-o10', 1, 'NEO Vortex brushless motor', 'REV-S652', 1, 9000);
INSERT INTO order_parcels (id, order_id, carrier, tracking_number, tracking_key, status, est_delivery, delivered_on, carrier_updated_at, created_at) VALUES
	('demo-o2-p', 'demo-o2', 'UPS', '1Z999AA10123456784', '1z999aa10123456784', 'in_transit', '2026-12-21', NULL, 1797613200000, 1797267600000),
	('demo-o3-p', 'demo-o3', 'FedEx', '000000000000', '000000000000', 'out_for_delivery', NULL, NULL, 1797613200000, 1797008400000),
	('demo-o5-p', 'demo-o5', 'UPS', '1Z999AA10123456784', '1z999aa10123456784', 'delivered', NULL, '2026-11-20', 1795194000000, 1794848400000),
	('demo-o6-p', 'demo-o6', 'USPS', '9400000000000000000000', '9400000000000000000000', 'delivered', NULL, '2026-11-11', 1794416400000, 1794157200000),
	('demo-o7-p', 'demo-o7', 'UPS', '1Z999AA10123456784', '1z999aa10123456784', 'delivered', NULL, '2026-10-19', 1792429200000, 1791997200000),
	('demo-o8-p', 'demo-o8', 'USPS', '9400000000000000000000', '9400000000000000000000', 'delivered', NULL, '2026-09-26', 1790442000000, 1790096400000),
	('demo-o9-p', 'demo-o9', 'UPS', '1Z999AA10123456784', '1z999aa10123456784', 'delivered', NULL, '2026-02-12', 1770915600000, 1770656400000),
	('demo-o10-p', 'demo-o10', 'FedEx', '000000000000', '000000000000', 'delivered', NULL, '2026-01-24', 1769274000000, 1768928400000);
INSERT INTO order_emails (id, gmail_id, from_address, subject, received_at, body_text, status, reason, result, readings, vendor_id, reviewed_by, created_at) VALUES
	('demo-e1', 'demo-e1', 'orders@am.example.com', 'Order confirmation S-1018', 1797613200000, 'Thanks for your order!

Your receipt for order S-1018 is attached. We’ll email you again when it ships.', 'Needs review', 'The items, shipping and tax don’t add up to the receipt total. Check the quantities against the PDF.', 'Total is off by $32.00', '[{"type":"order","vendor":"AndyMark","orderNumber":"S-1018","orderDate":"2026-12-18","items":[{"name":"HTD 5mm timing belt, 70T x 15mm","sku":"am-S070","qty":4,"unitCents":1500,"flag":""},{"name":"4\" compliant wheel, 45A durometer","sku":"am-S045","qty":6,"unitCents":1300,"flag":""},{"name":"1/2\" hex flanged bearing (10 pack)","sku":"am-S110","qty":1,"unitCents":3200,"flag":"The quantity wasn’t clear in the PDF text."}],"shippingCents":1450,"taxCents":0,"discountCents":null,"totalCents":21650,"parcels":[],"delivered":false}]', 'demo-am', NULL, 1797613200000),
	('demo-e9', 'demo-e9', 'orders@rev.example.com', 'Updated invoice for order S-1015', 1797526800000, 'One SPARK Flex is out of stock, so we removed it from your order. Your updated invoice is attached.', 'Needs review', 'This email disagrees with what we already have for order S-1015. The order stays as it is until you choose.', 'Order S-1015: quantity and total changed', '[{"type":"order","vendor":"REV Robotics","orderNumber":"S-1015","orderDate":"2026-12-11","items":[{"name":"NEO Vortex brushless motor","sku":"REV-S652","qty":2,"unitCents":9000,"flag":""},{"name":"SPARK Flex motor controller","sku":"REV-S159","qty":1,"unitCents":9000,"flag":""}],"shippingCents":0,"taxCents":0,"discountCents":null,"totalCents":27000,"parcels":[],"delivered":false}]', 'demo-rev', NULL, 1797526800000),
	('demo-e2', 'demo-e2', 'demo-jordan@example.com', 'Fwd: hardware store receipt', 1797354000000, 'Picked these up for the drivetrain. Receipt attached.', 'Couldn’t read', 'The attached PDF is a scan with no readable text. Enter the order from the picture.', 'Scanned PDF, no text found', '[]', NULL, NULL, 1797354000000),
	('demo-e3', 'demo-e3', 'sales@mc.example.com', 'Receipt for order S-1017', 1797526800000, 'Your receipt is attached.', 'Read', '', 'New order S-1017: 3 items, $110.50', '[{"type":"order","vendor":"McMaster-Carr","orderNumber":"S-1017","orderDate":"2026-12-17","items":[{"name":"10-32 x 1/2\" socket head screw (100 pack)","sku":"MC-S1032","qty":2,"unitCents":1420,"flag":""},{"name":"10-32 nylon-insert locknut (100 pack)","sku":"MC-S1033","qty":2,"unitCents":685,"flag":""},{"name":"1/4\" polycarbonate sheet, 24\" x 48\"","sku":"MC-S2448","qty":1,"unitCents":6840,"flag":""}],"shippingCents":0,"taxCents":0,"discountCents":null,"totalCents":11050,"parcels":[],"delivered":false}]', 'demo-mc', NULL, 1797526800000),
	('demo-e4', 'demo-e4', 'shipping@wcp.example.com', 'Your order S-1016 has shipped', 1797440400000, 'Good news! Order S-1016 is on its way.

Carrier: UPS
Tracking number: 1Z999AA10123456784', 'Read', '', 'Order S-1016: added UPS tracking number', '[{"type":"shipping","vendor":"West Coast Products","orderNumber":"S-1016","orderDate":"2026-12-14","items":[],"shippingCents":null,"taxCents":null,"discountCents":null,"totalCents":null,"parcels":[{"carrier":"UPS","trackingNumber":"1Z999AA10123456784"}],"delivered":false}]', 'demo-wcp', NULL, 1797440400000),
	('demo-e8', 'demo-e8', 'billing@wcp.example.com', 'Payment receipt for #S-1016', 1797354000000, 'We received your payment. Your receipt is attached.', 'Read', '', 'Order S-1016: nothing new', '[{"type":"order","vendor":"West Coast Products","orderNumber":"#S-1016","orderDate":"2026-12-14","items":[{"name":"20T 20DP spur gear, 1/2\" hex bore","sku":"WCP-S020","qty":4,"unitCents":1399,"flag":""},{"name":"60T 20DP spur gear, 1/2\" hex bore","sku":"WCP-S060","qty":2,"unitCents":2199,"flag":""},{"name":"1.125\" OD round flanged bearing","sku":"WCP-S112","qty":8,"unitCents":499,"flag":""},{"name":"1/2\" hex shaft, 36\" 7075 aluminum","sku":"WCP-S036","qty":2,"unitCents":2499,"flag":""}],"shippingCents":0,"taxCents":0,"discountCents":null,"totalCents":18984,"parcels":[],"delivered":false}]', 'demo-wcp', NULL, 1797354000000),
	('demo-e7', 'demo-e7', 'orders@wcp.example.com', 'Order confirmation S-1016', 1797267600000, 'Thanks for your order. A copy is attached.', 'Read', '', 'New order S-1016: 4 items, $189.84', '[{"type":"order","vendor":"West Coast Products","orderNumber":"S-1016","orderDate":"2026-12-14","items":[{"name":"20T 20DP spur gear, 1/2\" hex bore","sku":"WCP-S020","qty":4,"unitCents":1399,"flag":""},{"name":"60T 20DP spur gear, 1/2\" hex bore","sku":"WCP-S060","qty":2,"unitCents":2199,"flag":""},{"name":"1.125\" OD round flanged bearing","sku":"WCP-S112","qty":8,"unitCents":499,"flag":""},{"name":"1/2\" hex shaft, 36\" 7075 aluminum","sku":"WCP-S036","qty":2,"unitCents":2499,"flag":""}],"shippingCents":0,"taxCents":0,"discountCents":null,"totalCents":18984,"parcels":[],"delivered":false}]', 'demo-wcp', NULL, 1797267600000),
	('demo-e5', 'demo-e5', 'orders@rev.example.com', 'REV Robotics order S-1015', 1797008400000, 'Thank you for your order. Your receipt is attached.', 'Corrected', '', 'New order S-1015: 2 items, $360.00', '[{"type":"order","vendor":"REV Robotics","orderNumber":"S-1015","orderDate":"2026-12-11","items":[{"name":"NEO Vortex brushless motor","sku":"REV-S652","qty":2,"unitCents":9000,"flag":""},{"name":"SPARK Flex motor controller","sku":"REV-S159","qty":2,"unitCents":9000,"flag":""}],"shippingCents":0,"taxCents":0,"discountCents":null,"totalCents":36000,"parcels":[],"delivered":false}]', 'demo-rev', 'Jordan Lee', 1797008400000),
	('demo-e6', 'demo-e6', 'news@am.example.com', 'Holiday shipping deadlines', 1796922000000, 'Order by December 18 to receive your parts before the holidays.', 'Not an order', '', 'Nothing saved', '[{"type":"none","vendor":"","orderNumber":"","orderDate":null,"items":[],"shippingCents":null,"taxCents":null,"discountCents":null,"totalCents":null,"parcels":[],"delivered":false}]', 'demo-am', NULL, 1796922000000),
	('demo-c-o4', 'demo-c-o4', 'orders@dk.example.com', 'Order confirmation S-1014', 1796230800000, 'Thanks for your order. A copy is attached.', 'Read', '', 'New order S-1014: 1 item, $18.75', '[{"type":"order","vendor":"DigiKey","orderNumber":"S-1014","orderDate":"2026-12-02","items":[{"name":"JST PH 4-pin connector kit","sku":"DK-S004","qty":1,"unitCents":1875,"flag":""}],"shippingCents":0,"taxCents":0,"discountCents":null,"totalCents":1875,"parcels":[],"delivered":false}]', 'demo-dk', NULL, 1796230800000),
	('demo-c-o5', 'demo-c-o5', 'orders@am.example.com', 'Order confirmation S-1013', 1794848400000, 'Thanks for your order. A copy is attached.', 'Read', '', 'New order S-1013: 3 items, $190.00', '[{"type":"order","vendor":"AndyMark","orderNumber":"S-1013","orderDate":"2026-11-16","items":[{"name":"14T 20DP steel pinion gear, 8mm key","sku":"am-S014","qty":4,"unitCents":1200,"flag":""},{"name":"1/2\" hex flanged bearing (10 pack)","sku":"am-S110","qty":2,"unitCents":3200,"flag":""},{"name":"4\" compliant wheel, 45A durometer","sku":"am-S045","qty":6,"unitCents":1300,"flag":""}],"shippingCents":0,"taxCents":0,"discountCents":null,"totalCents":19000,"parcels":[],"delivered":false}]', 'demo-am', NULL, 1794848400000),
	('demo-c-o6', 'demo-c-o6', 'orders@amz.example.com', 'Order confirmation S-1012', 1794157200000, 'Thanks for your order. A copy is attached.', 'Read', '', 'New order S-1012: 2 items, $64.97', '[{"type":"order","vendor":"Amazon","orderNumber":"S-1012","orderDate":"2026-11-08","items":[{"name":"Wago 221 lever connector, 3-port (50 pack)","sku":"AMZ-S221","qty":1,"unitCents":2499,"flag":""},{"name":"12 AWG silicone wire, red and black, 25 ft","sku":"AMZ-S012","qty":2,"unitCents":1999,"flag":""}],"shippingCents":0,"taxCents":0,"discountCents":null,"totalCents":6497,"parcels":[],"delivered":false}]', 'demo-amz', NULL, 1794157200000),
	('demo-c-o7', 'demo-c-o7', 'orders@wcp.example.com', 'Order confirmation S-1011', 1791997200000, 'Thanks for your order. A copy is attached.', 'Read', '', 'New order S-1011: 2 items, $899.94', '[{"type":"order","vendor":"West Coast Products","orderNumber":"S-1011","orderDate":"2026-10-14","items":[{"name":"Kraken X60 brushless motor","sku":"WCP-S060K","qty":4,"unitCents":21799,"flag":""},{"name":"20T 20DP spur gear, 1/2\" hex bore","sku":"WCP-S020","qty":2,"unitCents":1399,"flag":""}],"shippingCents":0,"taxCents":0,"discountCents":null,"totalCents":89994,"parcels":[],"delivered":false}]', 'demo-wcp', NULL, 1791997200000),
	('demo-c-o8', 'demo-c-o8', 'orders@ctr.example.com', 'Order confirmation S-1010', 1790096400000, 'Thanks for your order. A copy is attached.', 'Read', '', 'New order S-1010: 1 item, $359.96', '[{"type":"order","vendor":"CTR Electronics","orderNumber":"S-1010","orderDate":"2026-09-22","items":[{"name":"CANcoder magnetic encoder","sku":"CTR-S002","qty":4,"unitCents":8999,"flag":""}],"shippingCents":0,"taxCents":0,"discountCents":null,"totalCents":35996,"parcels":[],"delivered":false}]', 'demo-ctr', NULL, 1790096400000),
	('demo-c-o9', 'demo-c-o9', 'orders@am.example.com', 'Order confirmation S-1009', 1770656400000, 'Thanks for your order. A copy is attached.', 'Read', '', 'New order S-1009: 3 items, $168.00', '[{"type":"order","vendor":"AndyMark","orderNumber":"S-1009","orderDate":"2026-02-09","items":[{"name":"84T 20DP aluminum gear, bearing bore","sku":"am-S084","qty":2,"unitCents":3800,"flag":""},{"name":"HTD 5mm timing belt, 70T x 15mm","sku":"am-S070","qty":4,"unitCents":1500,"flag":""},{"name":"1/2\" hex flanged bearing (10 pack)","sku":"am-S110","qty":1,"unitCents":3200,"flag":""}],"shippingCents":0,"taxCents":0,"discountCents":null,"totalCents":16800,"parcels":[],"delivered":false}]', 'demo-am', NULL, 1770656400000),
	('demo-c-o10', 'demo-c-o10', 'orders@rev.example.com', 'Order confirmation S-1008', 1768928400000, 'Thanks for your order. A copy is attached.', 'Read', '', 'New order S-1008: 2 items, $128.00', '[{"type":"order","vendor":"REV Robotics","orderNumber":"S-1008","orderDate":"2026-01-20","items":[{"name":"32T 32DP gear, 5mm hex bore","sku":"REV-S032","qty":4,"unitCents":950,"flag":""},{"name":"NEO Vortex brushless motor","sku":"REV-S652","qty":1,"unitCents":9000,"flag":""}],"shippingCents":0,"taxCents":0,"discountCents":null,"totalCents":12800,"parcels":[],"delivered":false}]', 'demo-rev', NULL, 1768928400000);
UPDATE order_emails SET reviewed_at = received_at + 3600000 WHERE id = 'demo-e5';
INSERT INTO order_email_attachments (id, email_id, filename, content_type, size, r2_key) VALUES
	('demo-e1-pdf', 'demo-e1', 'receipt.pdf', 'application/pdf', 12345, 'orders/demo-e1/receipt'),
	('demo-e9-pdf', 'demo-e9', 'receipt.pdf', 'application/pdf', 12345, 'orders/demo-e9/receipt'),
	('demo-e2-pdf', 'demo-e2', 'receipt.pdf', 'application/pdf', 12345, 'orders/demo-e2/receipt'),
	('demo-e3-pdf', 'demo-e3', 'receipt.pdf', 'application/pdf', 12345, 'orders/demo-e3/receipt'),
	('demo-e8-pdf', 'demo-e8', 'receipt.pdf', 'application/pdf', 12345, 'orders/demo-e8/receipt'),
	('demo-e7-pdf', 'demo-e7', 'receipt.pdf', 'application/pdf', 12345, 'orders/demo-e7/receipt'),
	('demo-e5-pdf', 'demo-e5', 'receipt.pdf', 'application/pdf', 12345, 'orders/demo-e5/receipt'),
	('demo-c-o4-pdf', 'demo-c-o4', 'receipt.pdf', 'application/pdf', 12345, 'orders/demo-c-o4/receipt'),
	('demo-c-o5-pdf', 'demo-c-o5', 'receipt.pdf', 'application/pdf', 12345, 'orders/demo-c-o5/receipt'),
	('demo-c-o6-pdf', 'demo-c-o6', 'receipt.pdf', 'application/pdf', 12345, 'orders/demo-c-o6/receipt'),
	('demo-c-o7-pdf', 'demo-c-o7', 'receipt.pdf', 'application/pdf', 12345, 'orders/demo-c-o7/receipt'),
	('demo-c-o8-pdf', 'demo-c-o8', 'receipt.pdf', 'application/pdf', 12345, 'orders/demo-c-o8/receipt'),
	('demo-c-o9-pdf', 'demo-c-o9', 'receipt.pdf', 'application/pdf', 12345, 'orders/demo-c-o9/receipt'),
	('demo-c-o10-pdf', 'demo-c-o10', 'receipt.pdf', 'application/pdf', 12345, 'orders/demo-c-o10/receipt');
INSERT INTO order_email_links (email_id, order_id, did) VALUES
	('demo-e3', 'demo-o1', 'Created the order with 3 items'),
	('demo-e4', 'demo-o2', 'Added the UPS tracking number'),
	('demo-e8', 'demo-o2', 'Nothing new'),
	('demo-e7', 'demo-o2', 'Created the order with 4 items'),
	('demo-e5', 'demo-o3', 'Created the order with 2 items'),
	('demo-c-o4', 'demo-o4', 'Created the order with 1 item'),
	('demo-c-o5', 'demo-o5', 'Created the order with 3 items'),
	('demo-c-o6', 'demo-o6', 'Created the order with 2 items'),
	('demo-c-o7', 'demo-o7', 'Created the order with 2 items'),
	('demo-c-o8', 'demo-o8', 'Created the order with 1 item'),
	('demo-c-o9', 'demo-o9', 'Created the order with 3 items'),
	('demo-c-o10', 'demo-o10', 'Created the order with 2 items');
INSERT INTO part_requests (id, item, qty, vendor, part, url, notes, requested_by, requested_by_name, created_at) VALUES
	('demo-q1', 'Blue threadlocker', 1, '', '', '', '', 'demo-sam', 'Sam Rivera', 1797613200000),
	('demo-q2', '10-32 nylon-insert locknut (100 pack)', 2, 'McMaster-Carr', 'MC-S1033', '', '', 'demo-alex', 'Alex Chen', 1797440400000),
	('demo-q5', '1/4" polycarbonate sheet, 24" x 48"', 2, 'McMaster-Carr', 'MC-S2448', '', '', 'demo-jordan', 'Jordan Lee', 1797440400000),
	('demo-q3', 'spur gears', 3, 'West Coast Products', '', 'https://wcproducts.com/products/spur-gears', '', 'demo-sam', 'Sam Rivera', 1797354000000),
	('demo-q4', '60T 20DP spur gear, 1/2" hex bore', 2, 'West Coast Products', 'WCP-S060', '', '', 'demo-alex', 'Alex Chen', 1797094800000),
	('demo-q6', 'neo motors', 2, 'REV Robotics', '', '', '', 'demo-sam', 'Sam Rivera', 1796922000000);
