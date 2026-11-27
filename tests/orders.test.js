import { describe, expect, test, jest, beforeEach, afterAll } from '@jest/globals';
import { ordersController, createOrdersController } from '../src/controllers/c_orders.js';
import * as db from '../src/config/db.js';

describe('ordersController', () => {
    afterAll(async () => {
        await db.endPool();
    });

    describe('createOrder validation', () => {
        let req, res, next;

        beforeEach(() => {
            req = {
                body: {
                    client_info: {
                        name: 'Ana',
                        last_name: 'Perez',
                        cedula: 'V-12345678',
                        country_code: '+58',
                        tlf_num: '04141234567'
                    },
                    delivery_type: 'delivery',
                    payment_method: 'pago_movil',
                    items: [
                        { product_id: 1, product_qty: 2 }
                    ]
                }
            };
            res = {
                status: jest.fn().mockReturnThis(),
                json: jest.fn().mockReturnThis()
            };
            next = jest.fn();
        });

        test('returns 400 if client_info is missing', async () => {
            delete req.body.client_info;
            await ordersController.createOrder(req, res, next);
            expect(res.status).toHaveBeenCalledWith(400);
            expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
                success: false,
                message: 'All fields are required.'
            }));
        });

        test('returns 400 if client_info is missing name, last_name, or tlf_num', async () => {
            req.body.client_info.name = '';
            await ordersController.createOrder(req, res, next);
            expect(res.status).toHaveBeenCalledWith(400);
            expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
                success: false,
                message: 'All client info fields are required.'
            }));
        });

        test('returns 400 if cedula is missing or invalid format', async () => {
            delete req.body.client_info.cedula;
            await ordersController.createOrder(req, res, next);
            expect(res.status).toHaveBeenCalledWith(400);
            expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
                success: false,
                message: 'A valid cedula (e.g. V-12345678) is required.'
            }));

            req.body.client_info.cedula = 'invalid-cedula';
            await ordersController.createOrder(req, res, next);
            expect(res.status).toHaveBeenCalledWith(400);
            expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
                success: false,
                message: 'A valid cedula (e.g. V-12345678) is required.'
            }));
        });

        test('returns 400 if phone format is invalid', async () => {
            req.body.client_info.tlf_num = '123';
            await ordersController.createOrder(req, res, next);
            expect(res.status).toHaveBeenCalledWith(400);
            expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
                success: false,
                message: 'Phone number must be a valid international format.'
            }));
        });

        test('returns 400 if delivery_type is invalid', async () => {
            req.body.delivery_type = 'teleport';
            await ordersController.createOrder(req, res, next);
            expect(res.status).toHaveBeenCalledWith(400);
            expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
                success: false,
                message: 'delivery_type must be one of: envio_nacional, delivery, retiro_tienda.'
            }));
        });
    });

    describe('getOrderReceipt', () => {
        let req, res, next;

        beforeEach(() => {
            req = {
                params: {
                    order_token: '550e8400-e29b-41d4-a716-446655440000'
                }
            };
            res = {
                status: jest.fn().mockReturnThis(),
                json: jest.fn().mockReturnThis()
            };
            next = jest.fn();
        });

        test('returns 400 if order_token is not a valid UUID', async () => {
            req.params.order_token = 'invalid-token';
            await ordersController.getOrderReceipt(req, res, next);
            expect(res.status).toHaveBeenCalledWith(400);
            expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
                success: false,
                message: 'Invalid order token format.'
            }));
        });
    });

    describe('createOrder discount pricing', () => {
        test('charges discounted unit prices and integer-cent total_amount when discount_percent > 0', async () => {
            const insertedOrderItems = [];
            let insertedOrderValues = null;

            const mockClient = {
                query: jest.fn(async (sql, params = []) => {
                    if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
                        return { rows: [] };
                    }
                    if (sql.includes('FROM tokki_shop.products') && sql.includes('FOR UPDATE')) {
                        expect(sql).toContain('discount_percent');
                        if (params[0] === 1) {
                            return {
                                rows: [{
                                    product_name: 'Gloss Conejito',
                                    product_price: '4.99',
                                    discount_percent: 20,
                                    qty_available: 10
                                }]
                            };
                        }
                        return {
                            rows: [{
                                product_name: 'Mochi Matcha',
                                product_price: '3.50',
                                discount_percent: 0,
                                qty_available: 10
                            }]
                        };
                    }
                    if (sql.includes('UPDATE tokki_shop.products')) {
                        return { rows: [] };
                    }
                    if (sql.includes('INSERT INTO tokki_shop.orders')) {
                        insertedOrderValues = params;
                        return { rows: [{ order_id: 77, order_token: '550e8400-e29b-41d4-a716-446655440000' }] };
                    }
                    if (sql.includes('INSERT INTO') && sql.includes('tokki_shop.order_items')) {
                        insertedOrderItems.push(params);
                        return { rows: [] };
                    }
                    return { rows: [] };
                }),
                release: jest.fn()
            };

            const mockDb = {
                getClient: jest.fn(async () => mockClient),
                query: jest.fn()
            };

            const controller = createOrdersController({
                db: mockDb,
                syncClient: async () => 55
            });

            const req = {
                body: {
                    client_info: {
                        name: 'Ana',
                        last_name: 'Perez',
                        cedula: 'V-12345678',
                        country_code: '+58',
                        tlf_num: '04141234567'
                    },
                    delivery_type: 'delivery',
                    payment_method: 'pago_movil',
                    items: [
                        { product_id: 1, product_qty: 2 },
                        { product_id: 2, product_qty: 1 }
                    ]
                }
            };
            const res = {
                status: jest.fn().mockReturnThis(),
                json: jest.fn().mockReturnThis()
            };
            const next = jest.fn();

            await controller.createOrder(req, res, next);

            expect(next).not.toHaveBeenCalled();
            expect(res.status).toHaveBeenCalledWith(201);
            // $4.99 @ 20% off = $3.99 * 2 = $7.98 + $3.50 = $11.48
            expect(insertedOrderValues[3]).toBe(11.48);
            expect(insertedOrderItems).toEqual([
                [77, 1, 'Gloss Conejito', 2, '3.99'],
                [77, 2, 'Mochi Matcha', 1, '3.50']
            ]);
            expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
                success: true,
                data: expect.objectContaining({
                    order_id: 77,
                    total_amount: 11.48,
                    items: [
                        { id: 1, name: 'Gloss Conejito', ordered_qty: 2, price: '3.99' },
                        { id: 2, name: 'Mochi Matcha', ordered_qty: 1, price: '3.50' }
                    ]
                })
            }));
            expect(mockClient.release).toHaveBeenCalledTimes(1);
        });
    });
});

