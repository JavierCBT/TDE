# Runbook 05: Multitenant PDB Lifecycle TDE Operations (Unplug/Plug, Clone, Relocate & Mode Consolidation)

> **Target Architecture:** Oracle Database 19c Multitenant (`CDB$ROOT` + PDBs) on Exadata RAC + Data Guard + OKV  
> **Scope:** Unplug/Plug key export & import vs. shared OKV, Remote DB-link cloning (`KEYSTORE IDENTIFIED BY`), Refreshable PDBs, PDB Relocate, United <-> Isolated mode conversion (`ISOLATE` / `UNITE`), and `OPEN_NO_MASTER_KEY` recovery  

---

## 1. Pre-Flight Keystore & Container Audit

Always validate keystore health across every cluster instance and container before any PDB lifecycle change:

```sql
ALTER SESSION SET CONTAINER = CDB$ROOT;

SELECT inst_id, con_id, wrl_type, wrl_parameter, status, wallet_type, keystore_mode
FROM gv$encryption_wallet
ORDER BY con_id, inst_id;

SELECT con_id, key_id, creator_pdbid, tag, activation_time, origin
FROM v$encryption_keys
ORDER BY con_id, activation_time DESC;

SELECT con_id, name, guid, open_mode, restricted FROM v$pdbs ORDER BY con_id;
```

---

## 2. Unplugging & Plugging a TDE-Encrypted PDB (`EXPORT` / `IMPORT ENCRYPTION KEYS`)

### Scenario A: File-Based Keystores (or Separate OKV Virtual Wallets)
Unplugging a PDB writes structural metadata to an XML descriptor (`UNPLUG INTO`)—**it never exports TDE Master Encryption Keys**. You must export the PDB's entire historical key chain before unplugging and import it after plugging into the target CDB.

#### Step 1: Export Encryption Keys Inside Source PDB
*(Critical: Execute inside `ALTER SESSION SET CONTAINER = <pdb>`, NEVER from `CDB$ROOT`, and omit `WITH IDENTIFIER IN` so the full key history exports.)*

```sql
ALTER SESSION SET CONTAINER = pdb_wealth;

ADMINISTER KEY MANAGEMENT EXPORT ENCRYPTION KEYS
  WITH SECRET "Export_Sec#2026"
  TO '/u01/app/oracle/admin/FINCORE_P/tde_exports/pdb_wealth_keys.p12'
  FORCE KEYSTORE
  IDENTIFIED BY "Src_Wallet_Pwd#2026";
```

#### Step 2: Close & Unplug PDB From Source `CDB$ROOT`
```sql
ALTER SESSION SET CONTAINER = CDB$ROOT;
ALTER PLUGGABLE DATABASE pdb_wealth CLOSE IMMEDIATE INSTANCES = ALL;
ALTER PLUGGABLE DATABASE pdb_wealth UNPLUG INTO '/u01/app/oracle/admin/FINCORE_P/pdb_xml/pdb_wealth.xml';
```

Copy datafiles (if moving cross-cluster), `pdb_wealth.xml`, and `pdb_wealth_keys.p12` securely to the target Exadata cluster (`chmod 600` on `.p12`).

#### Step 3: Plug Into Target CDB (Target Keystore Must Be Open)
```sql
ALTER SESSION SET CONTAINER = CDB$ROOT;
-- Ensure Target CDB keystore is OPEN first!
CREATE PLUGGABLE DATABASE pdb_wealth
  USING '/u01/app/oracle/admin/FINCORE_T/pdb_xml/pdb_wealth.xml'
  COPY;

-- Initial OPEN places PDB in RESTRICTED mode until keys are imported
ALTER PLUGGABLE DATABASE pdb_wealth OPEN INSTANCES = ALL;

-- Confirm violation message:
SELECT name, type, status, message, action
FROM pdb_plug_in_violations
WHERE name = 'PDB_WEALTH' AND status <> 'RESOLVED';
```

#### Step 4: Import Encryption Keys Inside Target PDB & Reopen Unrestricted
```sql
ALTER SESSION SET CONTAINER = pdb_wealth;

ADMINISTER KEY MANAGEMENT IMPORT ENCRYPTION KEYS
  WITH SECRET "Export_Sec#2026"
  FROM '/u01/app/oracle/admin/FINCORE_T/tde_exports/pdb_wealth_keys.p12'
  FORCE KEYSTORE
  IDENTIFIED BY "Tgt_Wallet_Pwd#2026"
  WITH BACKUP USING 'import_pdb_wealth';

-- Bounce PDB from CDB$ROOT to clear RESTRICTED mode across all RAC nodes
ALTER SESSION SET CONTAINER = CDB$ROOT;
ALTER PLUGGABLE DATABASE pdb_wealth CLOSE IMMEDIATE INSTANCES = ALL;
ALTER PLUGGABLE DATABASE pdb_wealth OPEN INSTANCES = ALL;
```

#### Step 5: Verify Plug-In Violations Resolved & Clean `GV$ENCRYPTION_WALLET`
```sql
SELECT con_id, name, open_mode, restricted FROM v$pdbs WHERE name = 'PDB_WEALTH';
SELECT inst_id, con_id, wrl_type, status, wallet_type, keystore_mode
FROM gv$encryption_wallet
ORDER BY con_id, inst_id;
```

*(Note: When adopting a legacy 19c **Non-CDB** into a CDB, run `EXPORT ENCRYPTION KEYS` on the open Non-CDB before `DBMS_PDB.DESCRIBE`, plug into Target CDB, run `IMPORT ENCRYPTION KEYS` inside the new PDB, bounce PDB, and execute `@?/rdbms/admin/noncdb_to_pdb.sql`.)*

### Scenario B: Shared OKV Virtual Wallet Plug-In (Zero Export File Needed)
If both Source CDB and Target CDB endpoints share the **same OKV Virtual Wallet (`FINCORE_TDE_WALLET`)** with Read/Modify access:
1. Ensure Target CDB's OKV keystore is `OPEN` (`CONTAINER = ALL`).
2. Plug `pdb_wealth` via XML—Target CDB resolves `pdb_wealth`'s existing `KEY_ID` directly inside OKV over port `5696` without manual `EXPORT`/`IMPORT ENCRYPTION KEYS`!
3. *(Recommended hygiene: after opening unrestricted on Target, run a fresh `SET KEY` inside `pdb_wealth` if key lineage rotation is required by policy.)*

---

## 3. Remote DB-Link PDB Cloning, Refreshable PDBs & PDB Relocation

### 3.1 Mandatory `KEYSTORE IDENTIFIED BY` Clause
When cloning, creating a refreshable PDB, or relocating an encrypted PDB over a DB link, Target `CDB$ROOT` **must** supply `KEYSTORE IDENTIFIED BY` (or `EXTERNAL STORE` for OKV / `tde_seps`):
- Omitting it fails immediately with **`ORA-46697: Keystore password required`**.
- Always pass the **Target CDB's** keystore password (not the source password!).

### 3.2 Avoiding `ORA-46659` (`master encryption keys for the given PDB not found`)
If the source PDB was itself previously cloned and never received its own dedicated `SET KEY` (`CREATOR_PDBID` points to an earlier source/seed), remote cloning fails with `ORA-17628` / `ORA-46659`.
- **Clean Prevention (on Source PDB):**
  ```sql
  ALTER SESSION SET CONTAINER = pdb_payments;
  ADMINISTER KEY MANAGEMENT SET KEY
    FORCE KEYSTORE IDENTIFIED BY "Src_Pwd#2026"
    WITH BACKUP USING 'pre_clone_ded_key';
  ```
- *(Or append `INCLUDING SHARED KEYS` on the Target `CREATE PLUGGABLE DATABASE` command when source shared keys cannot be rekeyed beforehand.)*

### 3.3 Remote Hot Clone & Refreshable PDB Syntax
```sql
ALTER SESSION SET CONTAINER = CDB$ROOT;

-- Standard remote clone (software wallet)
CREATE PLUGGABLE DATABASE pdb_payments_uat
  FROM pdb_payments@fincore_prod_link
  KEYSTORE IDENTIFIED BY "Tgt_Pwd#2026";

-- OKV / tde_seps external store variant + refreshable schedule
CREATE PLUGGABLE DATABASE pdb_payments_rep
  FROM pdb_payments@fincore_prod_link
  KEYSTORE IDENTIFIED BY EXTERNAL STORE
  INCLUDING SHARED KEYS
  REFRESH MODE EVERY 15 MINUTES;

ALTER PLUGGABLE DATABASE pdb_payments_uat OPEN INSTANCES = ALL;
```

### 3.4 Near-Zero-Downtime PDB Relocation (`RELOCATE AVAILABILITY MAX`)
```sql
ALTER SESSION SET CONTAINER = CDB$ROOT;

CREATE PLUGGABLE DATABASE pdb_risk
  FROM pdb_risk@fincore_old_link
  RELOCATE AVAILABILITY MAX
  KEYSTORE IDENTIFIED BY "Tgt_Pwd#2026";

-- Executes final cutover and opens on all target RAC instances
ALTER PLUGGABLE DATABASE pdb_risk OPEN READ WRITE INSTANCES = ALL;
```

*(Note on Physical Standby Data Guard: Whenever cloning, relocating, or plugging a PDB into a Data Guard Primary, review Runbook 02 Section 5—use `STANDBYS = NONE` + RMAN `RESTORE PLUGGABLE DATABASE ... FROM SERVICE` or configure `STANDBY_PDB_SOURCE_FILE_DBLINK`, and sync file wallets before `MRP0` applies redo if not using OKV.)*

---

## 4. United <-> Isolated Keystore Mode Conversion & Consolidation

### 4.1 Isolating a United PDB (`United` -> `Isolated`)
Use only when strict tenant key-custodian separation mandates an independent keystore at `$WALLET_ROOT/<PDB_GUID>/tde`:

```sql
-- Oracle 19c (19.11+ / 19.14+): Executed inside target PDB
ALTER SESSION SET CONTAINER = pdb_wealth;

ADMINISTER KEY MANAGEMENT FORCE ISOLATE KEYSTORE
  IDENTIFIED BY "Iso_Pdb_Pwd#2026"
  FROM ROOT KEYSTORE
  FORCE KEYSTORE IDENTIFIED BY "Root_Cdb_Pwd#2026"
  WITH BACKUP USING 'isolate_pdb_wealth';

-- Create standard Auto-Login for RAC inside the newly isolated PDB keystore (omit LOCAL!)
ADMINISTER KEY MANAGEMENT CREATE AUTO_LOGIN KEYSTORE
  FROM KEYSTORE IDENTIFIED BY "Iso_Pdb_Pwd#2026";
```

Verify `GV$ENCRYPTION_WALLET` (`ORDER BY con_id, inst_id`) now shows `KEYSTORE_MODE = ISOLATED` for `PDB_WEALTH` and `WRL_PARAMETER` points to `$WALLET_ROOT/<PDB_GUID>/tde/`.

### 4.2 Consolidating an Isolated PDB Back Into United Mode (`Isolated` -> `United`)

#### Method A: Native Online Consolidation (Oracle 19.11+ / 19.14+)
```sql
ALTER SESSION SET CONTAINER = pdb_wealth;

ADMINISTER KEY MANAGEMENT UNITE KEYSTORE
  IDENTIFIED BY "Iso_Pdb_Pwd#2026"
  WITH ROOT KEYSTORE
  FORCE KEYSTORE IDENTIFIED BY "Root_Cdb_Pwd#2026"
  WITH BACKUP USING 'unite_pdb_wealth';
```

*(Verify `GV$ENCRYPTION_WALLET` now reports `KEYSTORE_MODE = UNITED` and `WRL_PARAMETER` points back to `$WALLET_ROOT/tde/`.)*

#### Method B: Earlier 19c RU Consolidation Fallback (Pre-19.14 Manual Path)
If running an early 19c RU where `UNITE KEYSTORE` is unavailable:
1. Pause Standby `MRP0` (`APPLY-OFF`) if Data Guard uses file wallets.
2. Inside `PDB_WEALTH`: `EXPORT ENCRYPTION KEYS` to `/tmp/pdb_wealth_keys.p12`.
3. Inside `PDB_WEALTH`: `ALTER SYSTEM RESET TDE_CONFIGURATION SCOPE = BOTH SID = '*';`
4. Bounce `PDB_WEALTH` (`CLOSE IMMEDIATE` -> `OPEN`, opens `RESTRICTED` with `Wallet Key Needed`).
5. Inside `PDB_WEALTH`: `IMPORT ENCRYPTION KEYS` from `/tmp/pdb_wealth_keys.p12` into the now-United keystore (`WITH BACKUP`), then bounce `PDB_WEALTH` to clear `RESTRICTED`!
6. Sync updated `CDB$ROOT` wallet to Physical Standby and resume `APPLY-ON`.

---

## 5. Troubleshooting the Closed-PDB / `CONTAINER = ALL` Trap (`OPEN_NO_MASTER_KEY`)

### Symptom
`GV$ENCRYPTION_WALLET` shows `STATUS = OPEN` on `CON_ID = 1, 3, 4` but `STATUS = OPEN_NO_MASTER_KEY` on `CON_ID = 5` (`PDB_RISK`), and creating or encrypting tablespaces fails with `ORA-28361`.

### Root Causes
1. `ADMINISTER KEY MANAGEMENT SET KEY` (or `SET KEYSTORE OPEN`) ran in `CDB$ROOT` **without `CONTAINER = ALL`** (defaulting to `CONTAINER = CURRENT`).
2. `PDB_RISK` was `MOUNTED` (closed) when `SET KEY ... CONTAINER = ALL` or `REVERSE MIGRATE ... CONTAINER = ALL` executed—Oracle skipped the closed PDB (`ORA-46663`).

### Resolution
```sql
-- Verify all CON_IDs and key counts
SELECT inst_id, con_id, wrl_type, status, wallet_type, keystore_mode
FROM gv$encryption_wallet
ORDER BY con_id, inst_id;

-- Open affected PDB and activate its MEK (pause DG APPLY-OFF first if file-based!)
ALTER PLUGGABLE DATABASE pdb_risk OPEN INSTANCES = ALL;
ALTER SESSION SET CONTAINER = pdb_risk;
ADMINISTER KEY MANAGEMENT SET KEY
  FORCE KEYSTORE
  IDENTIFIED BY "Str0ng_Swiss_TDE_Pwd#2026"
  WITH BACKUP USING 'fix_open_no_mek_pdb5';
```
*(If `PDB_RISK` was skipped during an OKV `REVERSE MIGRATE`, temporarily set `TDE_CONFIGURATION='KEYSTORE_CONFIGURATION=FILE|OKV'`, execute `SET ENCRYPTION KEY ... REVERSE MIGRATE` inside `pdb_risk`, verify all `CON_ID`s, sync Standby, and restore `FILE`.)*
