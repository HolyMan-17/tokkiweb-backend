import * as defaultDb from '../config/db.js';
import { normalizeAndValidatePhone, normalizeAndValidateCedula } from '../utils/validate.js';
import { syncClientAndPhone } from '../utils/clientSync.js';
import { fetchOrderReceipt } from '../utils/orderReceipt.js';
import { upsertAdminUser } from '../middleware/auth.js';
import { validateOrderItems } from '../utils/productValidation.js';
import { parseIdParam, parseUuidParam } from '../utils/params.js';
import { computeEffectivePriceCents } from '../utils/pricing.js';

const ALLOWED_DELIVERY_TYPES = ['envio_nacional', 'delivery', 'retiro_tienda'];

export function createOrdersController({ db = defaultDb, syncClient = syncClientAndPhone } = {}) {
return {
    async createOrder(req, res, next) {
        const dbClient = await db.getClient();
        try{
            const {client_info, delivery_type, payment_method, items} = req.body;

            if(client_info === undefined || delivery_type === undefined || payment_method === undefined || items === undefined){
                return res.status(400).json({success: false, message: "All fields are required."})
            }
            if(!client_info.name || !client_info.last_name || !client_info.tlf_num){
                return res.status(400).json({success: false, message: "All client info fields are required."})
            }
            const normalizedCedula = normalizeAndValidateCedula(client_info.cedula);
            if(!normalizedCedula){
                return res.status(400).json({success: false, message: "A valid cedula (e.g. V-12345678) is required."})
            }
            const normalizedPhone = normalizeAndValidatePhone(client_info.country_code, client_info.tlf_num);
            if(!normalizedPhone){
                return res.status(400).json({success: false, message: "Phone number must be a valid international format."})
            }
            if(!delivery_type || !payment_method || !Array.isArray(items) || items.length === 0){
                return res.status(400).json({success: false, message: "Valid delivery_type, payment_method, and items are required."})
            }
            if (!ALLOWED_DELIVERY_TYPES.includes(delivery_type)){
                return res.status(400).json({success: false, message: "delivery_type must be one of: envio_nacional, delivery, retiro_tienda."})
            }
            const itemsCheck = validateOrderItems(items);
            if (!itemsCheck.ok){
                return res.status(400).json({success: false, message: itemsCheck.message})
            }

            await dbClient.query('BEGIN');

            const client_id = await syncClient(dbClient, {
                cedula: normalizedCedula,
                name: client_info.name,
                last_name: client_info.last_name,
                phone: normalizedPhone
            });

            let totalCents = 0;
            const ordered_items = [];
            for (const i of items){
                const prod_info = await dbClient.query(`
                    SELECT product_name, product_price, discount_percent, qty_available 
                    FROM tokki_shop.products 
                    WHERE product_id=$1 FOR UPDATE;
                    `, [i.product_id])
                if(prod_info.rows.length === 0){
                    await dbClient.query('ROLLBACK');
                    return res.status(404).json({"success": false, "message": "Product was not found."})
                }
                if(i.product_qty <= 0){
                    await dbClient.query('ROLLBACK');
                    return res.status(400).json({"success": false, "message": "Product quantity must be a positive number."})
                }
                if((prod_info.rows[0].qty_available - i.product_qty) >= 0){
                    await dbClient.query(
                    `UPDATE tokki_shop.products
                    SET qty_available = qty_available - $1, in_stock = (qty_available - $1 > 0)
                    WHERE product_id = $2`, [i.product_qty, i.product_id]);
                }
                else{
                    await dbClient.query('ROLLBACK');
                    return res.status(400).json({"success": false, "message": "Requested quantity is not available in the stock."})
                }
                const unitCents = computeEffectivePriceCents(
                    prod_info.rows[0].product_price,
                    prod_info.rows[0].discount_percent
                );
                const unitPrice = (unitCents / 100).toFixed(2);
                totalCents += i.product_qty * unitCents;
                ordered_items.push({"id": i.product_id, "name": prod_info.rows[0].product_name, "ordered_qty": i.product_qty, "price": unitPrice});
            }

            const total_amount = totalCents / 100;
            const orderValues = [client_id, normalizedPhone, delivery_type, total_amount, payment_method, null, 'pending'];
            const orderQuery = await dbClient.query(`
                INSERT INTO tokki_shop.orders(client_id, contact_phone, delivery_type, total_amount, payment_method, processed_by, status, created_at) 
                VALUES($1, $2, $3, $4, $5, $6, $7, NOW()) RETURNING order_id, order_token`, orderValues);
            
            for (const product of ordered_items){
                const orderItemsQuery = await dbClient.query(`INSERT INTO 
                    tokki_shop.order_items(order_id, product_id, product_name, product_qty, product_price)
                    VALUES($1, $2, $3, $4, $5)`, [orderQuery.rows[0].order_id, product.id, product.name, product.ordered_qty, product.price]);
            }
            await dbClient.query('COMMIT');
            return res.status(201).json({
                success: true,
                data: {
                    order_id: orderQuery.rows[0].order_id,
                    order_token: orderQuery.rows[0].order_token,
                    contact_phone: normalizedPhone,
                    delivery_type,
                    payment_method,
                    total_amount,
                    items: ordered_items
                },
                message: "Order has been successfully created."
            })
        }catch(err){
            if(dbClient){
                await dbClient.query('ROLLBACK');
            }
            next(err);
        }finally{
            if(dbClient){
                await dbClient.release();
            }
        }
    },

    async getAllOrders(req, res, next){
        try{
            const getQuery = `
                            SELECT ord.order_id, c.name, c.last_name, ord.contact_phone AS tlf_num, c.cedula,
                            ord.delivery_type, ord.payment_method, ord.total_amount, ord.status,
                            COUNT(o_i.product_id) AS item_count, ord.created_at
                            FROM tokki_shop.orders as ord 
                            INNER JOIN tokki_shop.clients as c 
                            ON ord.client_id=c.client_id 
                            INNER JOIN tokki_shop.order_items as o_i 
                            ON o_i.order_id=ord.order_id 
                            GROUP BY ord.order_id, c.name, c.last_name, ord.contact_phone, c.cedula, ord.delivery_type, ord.payment_method, ord.status
                            ORDER BY ord.order_id DESC;
                            `;
            const resGet = await db.query(getQuery);

            if(resGet.rows.length === 0){
                return res.status(200).json({success: true, message:"No orders have been placed."});
            }

            return res.status(200).json({success: true, data: resGet.rows})

        }catch(err){
            next(err);
        }
    },
    
    async getSingleOrder(req, res, next){
        try{
            const order_id = parseIdParam(req.params.order_id);
            if (!order_id){
                return res.status(400).json({success: false, message: "Invalid ID format."})
            }
            const getOrder = `
                            SELECT ord.order_id, ord.order_token, c.name, c.last_name, ord.contact_phone AS tlf_num, c.cedula,
                            ord.delivery_type, ord.payment_method, ord.total_amount, ord.status,
                            o_i.product_name, 
                            o_i.product_qty, o_i.product_price,
                            (o_i.product_qty * o_i.product_price) AS product_total,
                            ord.created_at
                            FROM tokki_shop.orders as ord 
                            INNER JOIN tokki_shop.clients as c 
                            ON ord.client_id=c.client_id 
                            INNER JOIN tokki_shop.order_items as o_i 
                            ON o_i.order_id=ord.order_id 
                            WHERE ord.order_id = $1;
                            `;
            const orderQuery = await db.query(getOrder, [order_id]);

            if(orderQuery.rows.length === 0){
                return res.status(404).json({success: false, message: "Order doesn't exist."})
            }

            const data = {
                order_id: orderQuery.rows[0].order_id,
                order_token: orderQuery.rows[0].order_token,
                status: orderQuery.rows[0].status,
                delivery_type: orderQuery.rows[0].delivery_type,
                payment_method: orderQuery.rows[0].payment_method,
                client: {
                    name: orderQuery.rows[0].name,
                    last_name: orderQuery.rows[0].last_name,
                    tlf_num: orderQuery.rows[0].tlf_num,
                    cedula: orderQuery.rows[0].cedula
                },
                total_amount: orderQuery.rows[0].total_amount,
                created_at: orderQuery.rows[0].created_at,
                items: orderQuery.rows.map(row => ({
                    product_name: row.product_name,
                    product_qty: row.product_qty,
                    product_price: row.product_price,
                    product_total: row.product_total
                }))
            };

            return res.status(200).json({success: true, data: data, message: "Order retrieved."})
        }catch(err){
            next(err);
        }
    },

    async getClientHistory(req, res, next){
        try{
            const client_id = parseIdParam(req.params.client_id);
            if (!client_id){
                return res.status(400).json({success: false, message: "Invalid ID format."})
            }
            const clientCheck = await db.query('SELECT client_id FROM tokki_shop.clients WHERE client_id = $1', [client_id]);
            if(clientCheck.rows.length === 0){
                return res.status(404).json({success: false, message: "Client doesn't exist."})
            }
            const getHistory = `
                            SELECT ord.order_id, c.name, c.last_name, ord.contact_phone AS tlf_num, c.cedula,
                            ord.delivery_type, ord.payment_method, ord.total_amount, ord.status,
                            COUNT(o_i.product_id) AS item_count, ord.created_at
                            FROM tokki_shop.orders as ord 
                            INNER JOIN tokki_shop.clients as c 
                            ON ord.client_id=c.client_id 
                            INNER JOIN tokki_shop.order_items as o_i 
                            ON o_i.order_id=ord.order_id WHERE ord.client_id = $1
                            GROUP BY ord.order_id, c.name, c.last_name, ord.contact_phone, c.cedula, ord.delivery_type, ord.payment_method, ord.status
                            ORDER BY ord.order_id DESC;
                            `;
            const historyQuery = await db.query(getHistory, [client_id]);

            if(historyQuery.rows.length === 0){
                return res.status(200).json({success: true, message:"No orders have been placed by this client."});
            }
        
            return res.status(200).json({success: true, data: historyQuery.rows});
        }catch(err){
            next(err);
        }
    },

    async cancelOrder(req, res, next){
        const dbClient = await db.getClient();
        try{
            const orderId = parseIdParam(req.params.order_id);
            if (!orderId){
                return res.status(400).json({success: false, message: "Invalid ID format."})
            }
            await dbClient.query('BEGIN');
            const getOrder =    ` 
                                     SELECT status
                                     FROM tokki_shop.orders 
                                     WHERE order_id=$1
                                     FOR UPDATE;
                                 `;
            const queryStatus = await dbClient.query(getOrder, [orderId]);
            if(queryStatus.rows.length === 0){
                await dbClient.query('ROLLBACK');
                return res.status(404).json({success: false, message: "Order doesn't exist."});
            }
            if(queryStatus.rows[0].status !== "pending"){
                await dbClient.query('ROLLBACK');
                return res.status(400).json({success: false, message: "Order can only be canceled while pending."});
            }

            const getItems =    `
                                     SELECT product_id, product_qty 
                                     FROM tokki_shop.order_items 
                                     WHERE order_id=$1
                                 `;
            const queryItems = await dbClient.query(getItems, [orderId]);
            for (const item of queryItems.rows){
                const addBack = item.product_qty;
                const prod_id = item.product_id;
                const restock = `
                                     UPDATE tokki_shop.products 
                                     SET qty_available = qty_available + $1, in_stock = (qty_available + $1 > 0)
                                     WHERE product_id = $2;
                                 `;
                await dbClient.query(restock, [addBack, prod_id]);
            }

            const updateStatus = `
                                     UPDATE tokki_shop.orders SET status='canceled', processed_by=$2 WHERE order_id=$1 RETURNING
                                     order_id, status, processed_by;
                                 `;
            await upsertAdminUser(dbClient, req.adminUser);
            await dbClient.query(updateStatus,[orderId, req.adminUser.clerk_user_id]);

            await dbClient.query('COMMIT');
            return res.status(200).json({success: true, message: "Order was canceled.", })
        }catch(err){
            if(dbClient){
                await dbClient.query('ROLLBACK');
            }
            next(err);
        }finally{
            if(dbClient){
                await dbClient.release();
            }
        }
    },

    async approveOrder(req, res, next){
        const dbClient = await db.getClient();
        try{
            const orderId = parseIdParam(req.params.order_id);
            if (!orderId){
                return res.status(400).json({success: false, message: "Invalid ID format."})
            }
            await dbClient.query('BEGIN');
            const verifyOrder = `SELECT order_id, status FROM tokki_shop.orders WHERE order_id=$1 FOR UPDATE;`;
            const retrieveRow = await dbClient.query(verifyOrder, [orderId]);
            if(retrieveRow.rows.length === 0){
                await dbClient.query('ROLLBACK');
                return res.status(404).json({success: false, message: "Requested order doesn't exist."});
            }
            else if(retrieveRow.rows[0].status !== 'pending'){
                await dbClient.query('ROLLBACK');
                return res.status(400).json({success: false, message: "Order has already been processed."});
            }

            const updateStatus =    `
                                         UPDATE tokki_shop.orders SET status='approved', processed_by=$2 WHERE order_id=$1
                                         RETURNING order_id, status, processed_by;
                                     `;
            await upsertAdminUser(dbClient, req.adminUser);
            const updateQuery = await dbClient.query(updateStatus, [orderId, req.adminUser.clerk_user_id]);
            await dbClient.query('COMMIT');
            return res.status(200).json({success: true, message: "Order was successfully approved", data: updateQuery.rows[0]})
        }catch(err){
            if(dbClient) await dbClient.query('ROLLBACK');
            next(err);
        }finally{
            if(dbClient){
                await dbClient.release();
            }
        }
    },

    async getOrderReceipt(req, res, next){
        try{
            const orderToken = parseUuidParam(req.params.order_token);
            if (!orderToken){
                return res.status(400).json({success: false, message: "Invalid order token format."});
            }
            const data = await fetchOrderReceipt(db, orderToken);

            if(!data){
                return res.status(404).json({success: false, message: "Order doesn't exist."});
            }

            return res.status(200).json({success: true, data, message: "Order retrieved."});
        }catch(err){
            next(err);
        }
    }
};
}

export const ordersController = createOrdersController();

