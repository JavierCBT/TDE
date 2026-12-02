# Runbook 04: PDB Online Tablespace Encryption & Exadata Storage Cell Internals

> **Target Platform:** Oracle Exadata Database Machine (19c Multitenant CDB/PDB RAC + Exadata Storage Software)  
> **Scope:** PDB-scoped online tablespace encryption, Smart Scan hardware decryption offload, HCC interaction, RMAN PDB PITR, Data Pump, and GoldenGate  

---

## 1. Pre-Flight Requirements for PDB-Level Online Encryption

1. **Active Open Keystore for Target PDB:** Verify `GV$ENCRYPTION_WALLET` shows `STATUS = OPEN` (and **never** `OPEN_NO_MASTER_KEY` or `CLOSED`) across **all** RAC instances for both `CON_ID = 1` and the target PDB's `CON_ID`.
2. **Compatible Version:** `COMPATIBLE` must be `>= 11.2.0.2` (standard 19c production is `19.0.0.0`).
3. **Container Scope Discipline:** Tablespaces belong to their owning PDB. Executing `ALTER TABLESPACE CORE_TXN_DATA ...` from `CDB$ROOT` fails with `ORA-00959`; always run `ALTER SESSION SET CONTAINER = <pdb_name>;` first.
4. **Storage Headroom (`+DATA`):** Online conversion operates **datafile-by-datafile**, cloning each datafile into an encrypted shadow file while synchronizing live DML, then swapping headers atomically.
   - Free ASM usable space (`V$ASM_DISKGROUP.USABLE_FILE_MB`) on **both Primary and Physical Standby** must exceed the **largest single datafile** inside the target PDB tablespace.
5. **Data Guard Standby Settings:** Confirm `STANDBY_FILE_MANAGEMENT = AUTO` on `FINCORE_S` before starting conversion so shadow OMF datafiles instantiate cleanly during redo apply.

```sql
-- Audit wallet readiness across cluster and containers
SELECT inst_id, con_id, wrl_type, status, wallet_type, keystore_mode
FROM gv$encryption_wallet
ORDER BY con_id, inst_id;

-- Check largest datafile per tablespace inside target PDB
ALTER SESSION SET CONTAINER = pdb_payments;
SELECT tablespace_name,
       ROUND(MAX(bytes)/1024/1024/1024, 2) AS max_datafile_gb,
       ROUND(SUM(bytes)/1024/1024/1024, 2) AS total_ts_gb
FROM dba_data_files
GROUP BY tablespace_name
ORDER BY total_ts_gb DESC;

-- Check ASM diskgroup headroom
SELECT name, ROUND(free_mb/1024, 2) AS free_gb, ROUND(usable_file_mb/1024, 2) AS usable_gb
FROM v$asm_diskgroup;
```

---

## 2. Executing Online Tablespace Encryption Inside a PDB

### 2.1 ASM / OMF Databases (Strictly Omit `FILE_NAME_CONVERT`)
In Exadata environments using Oracle Managed Files (OMF) on `+DATA`, passing `FILE_NAME_CONVERT` triggers `ORA-28437: unexpected FILE_NAME_CONVERT clause with Oracle Managed Files`:

```sql
ALTER SESSION SET CONTAINER = pdb_payments;

ALTER TABLESPACE CORE_TXN_DATA
  ENCRYPTION ONLINE USING 'AES256'
  ENCRYPT;
```

*(Always specify `USING 'AES256'` explicitly—omitting `USING` defaults to `AES128`!)*

### 2.2 Non-OMF Filesystem / ACFS Databases (With `FILE_NAME_CONVERT`)
When explicit non-OMF datafile paths exist inside a PDB:

```sql
ALTER SESSION SET CONTAINER = pdb_wealth;

ALTER TABLESPACE WEALTH_LEDGER
  ENCRYPTION ONLINE USING 'AES256'
  ENCRYPT
  FILE_NAME_CONVERT = (
    '/u02/oradata/FINCORE_P/pdb_wealth/ledger01.dbf',
    '/u02/oradata/FINCORE_P/pdb_wealth/ledger01_enc.dbf'
  );
```

### 2.3 Multi-PDB Progress Monitoring & Crash Recovery (`FINISH`)
Run from `CDB$ROOT` to inspect all PDBs simultaneously:

```sql
ALTER SESSION SET CONTAINER = CDB$ROOT;

SELECT c.con_id, c.name AS pdb_name, t.name AS ts_name,
       e.encryptedts, e.encryptionalg, e.status
FROM v$containers c
JOIN v$tablespace t ON c.con_id = t.con_id
JOIN v$encrypted_tablespaces e ON t.con_id = e.con_id AND t.ts# = e.ts#
ORDER BY c.con_id, t.name;

-- Track active datafile encryption progress across RAC instances
SELECT inst_id, con_id, sid, serial#, opname, sofar, totalwork,
       ROUND(sofar / NULLIF(totalwork, 0) * 100, 1) AS pct_complete
FROM gv$session_longops
WHERE opname LIKE '%Encrypt%' OR sofar <> totalwork
ORDER BY con_id, inst_id;
```

**Crash / Interruption Recovery:** If an instance reset interrupts conversion mid-run (leaving `STATUS = ENCRYPTING`), never delete OMF shadow files manually. Switch back into the owning PDB and run `FINISH`:

```sql
ALTER SESSION SET CONTAINER = pdb_payments;
ALTER TABLESPACE CORE_TXN_DATA ENCRYPTION ONLINE FINISH ENCRYPT;
```

---

## 3. Exadata Smart Scan Hardware Offload Internals

Exadata Storage Software (`>= 11.2.0.2`) executes full **Smart Scan** acceleration on TDE-encrypted PDB tablespaces:

1. **Scoped Tablespace Key Push (Never the MEK):** During a Smart Scan (`cell smart table scan` / `cell smart index scan`) against `PDB_PAYMENTS.CORE_TXN_DATA`, the compute node securely passes **only that tablespace's scoped decryption key** (never the CDB or PDB Master Encryption Key) over the private InfiniBand / RoCE interconnect (RDS).
2. **In-Cell Intel AES-NI Decryption:** Each Storage Cell decrypts 8KB database blocks in cell memory via hardware Intel AES-NI **before** Storage Index checks, predicate filtering (`WHERE`), and column projection.
3. **Filtered Return:** Only qualifying projected rows return to the compute tier.

```sql
-- Verify offload metrics across RAC instances
SELECT inst_id, name, ROUND(value/1024/1024/1024, 2) AS gb
FROM gv$sysstat
WHERE name IN (
  'cell physical IO interconnect bytes',
  'cell physical IO bytes eligible for predicate offload',
  'cell physical IO interconnect bytes returned by smart scan',
  'cell smart table scan'
)
ORDER BY name, inst_id;
```

---

## 4. Hybrid Columnar Compression (HCC) + TDE Interaction

- **Mandatory Order of Operations:** Compress **FIRST**, encrypt **SECOND** (`Plaintext Rows -> HCC Compression Unit -> TDE AES-256 Encryption`). Because AES-256 ciphertext has near-maximal entropy, compressing after encryption collapses `10x–15x` HCC savings down to `1x`.
- **Smart Scan + HCC + TDE Read Flow:** Storage Cells read encrypted HCC Compression Units -> decrypt via AES-NI in cell RAM -> decompress only referenced HCC columns -> evaluate `WHERE` predicates -> return matching rows.
- **CPU & AWR Watchpoints:** Bulk writes (`CTAS`, `INSERT /*+ APPEND */`, `ALTER TABLE MOVE ONLINE`) execute HCC compression + AES-256 encryption on the **DB compute node** and drive heavy redo (`log file sync`, `log file parallel write`). On peak Smart Scans, monitor Exadata Cell CPU via CellCLI (`LIST METRICCURRENT WHERE name LIKE 'CL_CPUT%'`).

---

## 5. RMAN PDB Backups, Data Pump & GoldenGate

### 5.1 RMAN PDB Backups, Double Encryption & PDB PITR
- **No Double Encryption:** RMAN backs up already-encrypted PDB tablespace blocks in encrypted form. Avoid enabling `CONFIGURE ENCRYPTION FOR DATABASE ON` globally over TDE-encrypted PDBs—it forces DB compute nodes to re-encrypt encrypted blocks in software.
- **PDB PITR & `DUPLICATE PLUGGABLE DATABASE` Key Rule:** RMAN **never** includes `ewallet.p12` or OKV secrets in backupsets or controlfile autobackups. Restoring or running Point-In-Time Recovery (`RECOVER PLUGGABLE DATABASE pdb_payments UNTIL TIME ...`) on an auxiliary/target CDB requires `WALLET_ROOT` and **every historical `KEY_ID`** active when those PDB backups and archived redo logs were generated.

### 5.2 Data Pump (`expdp` / `impdp`) Against Encrypted PDBs
Always target the **PDB service name** (never `CDB$ROOT`), and remember Data Pump reads decrypted rows via SQL—writes `.dmp` files in **plaintext** unless explicitly encrypted:

```bash
expdp system@pdb_payments_svc DIRECTORY=dp_dir DUMPFILE=payments_%U.dmp \
  SCHEMAS=CORE_BANK ENCRYPTION=ALL ENCRYPTION_MODE=PASSWORD \
  ENCRYPTION_PASSWORD="Dp_Export_Secret#2026"
```

*(Use `PASSWORD` for portable Prod-to-UAT PDB refreshes, `TRANSPARENT` inside the same wallet/OKV domain, or `DUAL` to support both.)*

### 5.3 Oracle GoldenGate Multitenant Integrated Extract
- **Integrated Extract (Mandatory for 19c CDB/PDB):** Registers at `CDB$ROOT` (`REGISTER EXTRACT ext_fin DATABASE CONTAINER (pdb_payments, pdb_wealth)`), leveraging the CDB's open SGA keystore/OKV session via LogMiner to decrypt redo vectors across all United Mode PDBs transparently—even across live `SET KEY ... CONTAINER = ALL` rotations. Enable `ENCRYPTTRAIL AES256` to protect trail files on disk.
