USE swapx_db;

INSERT IGNORE INTO STUDENT (
    usn,
    name,
    email,
    password_hash,
    department,
    branch,
    sem,
    dob,
    upi_id,
    token_balance,
    trust_score
) VALUES
(
    '01FE23BCS001',
    'Aarav Sharma',
    '01fe23bcs001@kletech.ac.in',
    '$2b$10$testplaceholderhashforlocaldevonly000000000000000001',
    'School of Computer Science & Engineering',
    'CSE',
    5,
    '2005-04-12',
    'aarav.001@okaxis',
    50,
    10
),
(
    '01FE23BCS002',
    'Diya Kulkarni',
    '01fe23bcs002@kletech.ac.in',
    '$2b$10$testplaceholderhashforlocaldevonly000000000000000002',
    'School of Computer Science & Engineering',
    'CSE',
    5,
    '2005-08-23',
    'diya.002@okicici',
    50,
    8
);
