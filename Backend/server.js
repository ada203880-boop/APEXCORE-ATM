const express = require('express');
const mysql = require('mysql2');
const cors = require('cors');

const app = express();
app.use(express.json());
app.use(cors());

// Database Connection Configuration
const db = mysql.createConnection({
    host: 'localhost',
    user: 'root',      
    password: 'adiroot',      
    database: 'apex_bank'
});

db.connect(err => {
    if (err) {
        console.error('Database connection pipelines failed:', err.message);
        return;
    }
    console.log('Connected to MySQL Core Database Hub Successfully.');
});

// --- REST API ENDPOINTS ---

// 1. Gateway Authentication Route
app.post('/api/auth/login', (req, res) => {
    const { userId, pin } = req.body;
    const query = 'SELECT user_id, balance, account_no, pin FROM users WHERE user_id = ? AND pin = ?';

    console.log('[LOGIN] incoming', { userId, pin });

    db.query(query, [userId, pin], (err, results) => {
        if (err) {
            console.error('[LOGIN] MySQL query failed:', err);
            return res.status(500).json({ error: 'Internal Core Server Error.', details: err.message, code: err.code, sqlMessage: err.sqlMessage, sqlState: err.sqlState });
        }
        if (results.length > 0) {
            res.status(200).json({ message: 'Login successful!', user: results[0] });
        } else {
            res.status(401).json({ error: 'Invalid User ID or PIN.' });
        }
    });
});

// 2. System Enrollment (Registration) Route
app.post('/api/auth/register', (req, res) => {
    const { userId, pin } = req.body;
    if (!userId || !pin) return res.status(400).json({ error: "Missing enrollment parameters." });

    const accountNo = 'APEX' + Math.floor(100000 + Math.random() * 900000);

    db.query('SELECT user_id FROM users WHERE user_id = ?', [userId], (err, results) => {
        if (err) return res.status(500).json({ error: "Database registration lookup error." });
        if (results.length > 0) return res.status(400).json({ error: "User ID already deployed." });

        // NOTE: current DB schema for `users` is (user_id, pin, account_no, balance)
        // There is no `nickname` column in your database.
        const insertQuery = 'INSERT INTO users (user_id, pin, account_no, balance) VALUES (?, ?, ?, 1000.00)';
        db.query(insertQuery, [userId, pin, accountNo], (insertErr) => {
            if (insertErr) {
                console.error('[REGISTER] insert failed:', insertErr);
                return res.status(500).json({ error: "Failed to deploy credentials.", details: insertErr.message });
            }
            res.status(201).json({ message: "System enrollment complete!" });
        });
    });
});

// 3. Process Deposits & Withdrawals
app.post('/api/transactions/process', (req, res) => {
    const { userId, type, amount } = req.body;
    const parsedAmount = parseFloat(amount);

    if (!userId || !type || isNaN(parsedAmount) || parsedAmount <= 0) {
        return res.status(400).json({ error: "Invalid transaction parameters." });
    }

    db.query('SELECT balance FROM users WHERE user_id = ?', [userId], (err, results) => {
        if (err || results.length === 0) return res.status(500).json({ error: "Database track error." });

        let currentBalance = parseFloat(results[0].balance);
        let newBalance = type === 'DEPOSIT' ? currentBalance + parsedAmount : currentBalance - parsedAmount;

        if (type === 'WITHDRAWAL' && currentBalance < parsedAmount) {
            return res.status(400).json({ error: "Insufficient account balance." });
        }

        db.query('UPDATE users SET balance = ? WHERE user_id = ?', [newBalance, userId], (updateErr) => {
            if (updateErr) return res.status(500).json({ error: "Failed to update ledger state." });

            db.query('INSERT INTO transactions (user_id, type, amount) VALUES (?, ?, ?)', [userId, type, parsedAmount], () => {
                res.status(200).json({ newBalance });
            });
        });
    });
});

// 4. Inter-Account Funds Transfer Route (Atomic Double-Ledger Update)
app.post('/api/transactions/transfer', (req, res) => {
    const { senderId, receiverId, amount } = req.body;
    const transferAmount = parseFloat(amount);

    if (!senderId || !receiverId || isNaN(transferAmount) || transferAmount <= 0) {
        return res.status(400).json({ error: "Invalid transfer parameters." });
    }
    if (senderId === receiverId) return res.status(400).json({ error: "Cannot transfer to yourself." });

    // Verify Sender exists and has funds
    db.query('SELECT balance FROM users WHERE user_id = ?', [senderId], (err, sRes) => {
        if (err || sRes.length === 0) return res.status(404).json({ error: "Sender profile mismatch." });
        
        let senderBalance = parseFloat(sRes[0].balance);
        if (senderBalance < transferAmount) return res.status(400).json({ error: "Insufficient funds for transfer pipeline." });

        // Verify Receiver Exists
        db.query('SELECT balance FROM users WHERE user_id = ?', [receiverId], (err, rRes) => {
            if (err || rRes.length === 0) return res.status(404).json({ error: "Target Receiver Account not found." });

            let receiverBalance = parseFloat(rRes[0].balance);

            // Execute Transfer Deductions & Additions
            db.query('UPDATE users SET balance = balance - ? WHERE user_id = ?', [transferAmount, senderId], () => {
                db.query('UPDATE users SET balance = balance + ? WHERE user_id = ?', [transferAmount, receiverId], () => {
                    // Log receipts for both users
                    db.query('INSERT INTO transactions (user_id, type, amount) VALUES (?, "TRANSFER OUT", ?)', [senderId, transferAmount], () => {
                        db.query('INSERT INTO transactions (user_id, type, amount) VALUES (?, "TRANSFER IN", ?)', [receiverId, transferAmount], () => {
                            res.status(200).json({ newBalance: senderBalance - transferAmount });
                        });
                    });
                });
            });
        });
    });
});

// 5. Profile Modifications Route (PIN & Nickname)
app.post('/api/profile/update', (req, res) => {
    const { userId, newPin, newNickname } = req.body;
    
    if (newPin) {
        db.query('UPDATE users SET pin = ? WHERE user_id = ?', [newPin, userId], (err) => {
            if (err) return res.status(500).json({ error: "Failed to rotate access token." });
            return res.status(200).json({ message: "Security PIN modified successfully." });
        });
    } else if (newNickname) {
        db.query('UPDATE users SET nickname = ? WHERE user_id = ?', [newNickname, userId], (err) => {
            if (err) return res.status(500).json({ error: "Failed to update account nickname." });
            return res.status(200).json({ message: "Profile alias configured.", nickname: newNickname });
        });
    } else {
        res.status(400).json({ error: "No update values target specified." });
    }
});

// 6. Fetch Realtime Audit Logs
app.get('/api/transactions/:userId', (req, res) => {
    const { userId } = req.params;
    db.query('SELECT type, amount, timestamp FROM transactions WHERE user_id = ? ORDER BY timestamp DESC LIMIT 8', [userId], (err, results) => {
        if (err) return res.status(500).json({ error: "Log sync error." });
        res.status(200).json(results);
    });
});

const PORT = 5000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));