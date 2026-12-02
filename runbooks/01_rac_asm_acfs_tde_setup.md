# Runbook 01: Oracle 19c Multitenant (CDB/PDB) TDE Setup on Exadata RAC (ASM / ACFS)

> **Target Environment:** Oracle Database 19c (19.x) **Multitenant CDB/PDB** (`V$DATABASE.CDB = 'YES'`) on 2-Node Exadata RAC (`FINCORE1`, `FINCORE2`, `DB_UNIQUE_NAME = FINCORE_P`)  
> **Container Topology:** `CDB$ROOT` (`CON_ID = 1`), `PDB$SEED` (`CON_ID = 2`), Application PDBs (`PDB_PAYMENTS`, `PDB_WEALTH`, `PDB_RISK`)  
> **Keystore Architecture:** **United Mode** shared software keystore (`ewallet.p12` + standard Auto-Login `cwallet.sso`) on shared **ASM** or **ACFS**  
> **Compliance Standard:** Tier-1 Swiss Banking High Availability, Separation of Duties (`SYSKM`), & Key Lifecycle Controls  

---

## 1. Architectural Decisions & Pre-Flight Checks

### 1.1 Multitenant United Mode vs. Isolated Mode
- **United Mode (Bank Default):** `WALLET_ROOT` and `TDE_CONFIGURATION` are configured once in `CDB$ROOT`. A single shared keystore at `$WALLET_ROOT/tde/` holds the Master Encryption Keys (MEKs) for `CDB$ROOT` and every open PDB. Each PDB still owns a **unique `KEY_ID`**, while operations run centrally via `CONTAINER = ALL`.
  - In `GV$ENCRYPTION_WALLET`, `CON_ID = 1` (`CDB$ROOT`) displays `KEYSTORE_MODE = NONE`, while United PDBs (`CON_ID >= 3`) display `KEYSTORE_MODE = UNITED`.
- **Isolated Mode (Exception Only):** Setting `TDE_CONFIGURATION` inside an individual PDB (`ALTER SESSION SET CONTAINER = <pdb>;`) switches that PDB to `KEYSTORE_MODE = ISOLATED` with its own keystore under `$WALLET_ROOT/<PDB_GUID>/tde/`. Root `CONTAINER = ALL` commands do **not** manage isolated PDBs.

### 1.2 Critical Multitenant Syntax Traps
1. **`CONTAINER = ALL` vs. Default `CONTAINER = CURRENT`:** When connected to `CDB$ROOT`, omitting `CONTAINER = ALL` on `SET KEYSTORE OPEN`, `SET KEYSTORE CLOSE`, or `SET KEY` targets **only `CDB$ROOT` (`CON_ID = 1`)**! Every PDB remains `CLOSED` or `OPEN_NO_MASTER_KEY` (or misses rotation).
2. **`MOUNTED` (Closed) PDB Trap:** `ADMINISTER KEY MANAGEMENT SET KEY ... CONTAINER = ALL` skips PDBs that are currently `MOUNTED` (raising `ORA-46663` or leaving that `CON_ID` in `OPEN_NO_MASTER_KEY` when opened later). Always open all read-write user PDBs (`ALTER PLUGGABLE DATABASE ALL OPEN;`) before CDB-wide key creation or rotation.
3. **File-Level Keystore Commands (`CREATE KEYSTORE`, `CREATE AUTO_LOGIN KEYSTORE`, `BACKUP KEYSTORE`):** These operate on the container's wallet file directly and omit `CONTAINER = ALL`; always explicitly set `ALTER SESSION SET CONTAINER = CDB$ROOT;` first for United Mode.

### 1.3 Parameter Hierarchy (`WALLET_ROOT` & `TDE_CONFIGURATION` vs. `sqlnet.ora`)
- `WALLET_ROOT`: **Static** CDB-level SPFILE parameter (`SCOPE = SPFILE SID = '*'`; cluster restart required). Oracle automatically appends `/tde` (`$WALLET_ROOT/tde`), `/<PDB_GUID>/tde`, `/okv`, and `/tde_seps`. **Never** include trailing `/tde` in `WALLET_ROOT` (causes `ORA-28353`).
- `TDE_CONFIGURATION`: **Dynamic** parameter (`SCOPE = BOTH`). Set to `'KEYSTORE_CONFIGURATION=FILE'` in `CDB$ROOT` for ASM/ACFS software wallets.
- Remove any legacy `ENCRYPTION_WALLET_LOCATION` or `WALLET_LOCATION` entries from `$ORACLE_HOME/network/admin/sqlnet.ora` and `$TNS_ADMIN/sqlnet.ora` across **all** Exadata compute nodes.

### 1.4 Shared ASM vs. Shared ACFS Storage Choice

| Storage Option | Example `WALLET_ROOT` | United TDE File Path | Strengths | Key Caveat (OKV & Isolated Mode) |
| :--- | :--- | :--- | :--- | :--- |
| **Oracle ASM** | `+DATA/FINCORE_P/wallet` | `+DATA/FINCORE_P/wallet/tde/` | Zero extra mount dependencies; native Grid Infrastructure redundancy. | Non-POSIX: OS binaries/configs (`$WALLET_ROOT/okv/conf/okvclient.ora`) cannot reside inside ASM when migrating to OKV later; directories must be pre-created via `asmcmd mkdir`. |
| **Oracle ACFS** | `/acfs_tde/FINCORE_P/wallet` | `/acfs_tde/FINCORE_P/wallet/tde/` | Cluster-wide POSIX filesystem visible across RAC nodes; natively supports `/tde`, `/<PDB_GUID>/tde`, and backup tooling. | Requires active ADVM volume & ACFS CRS mount resource across all RAC nodes. |

### 1.5 Auto-Login vs. Local Auto-Login in RAC
- **Standard Auto-Login (`CREATE AUTO_LOGIN KEYSTORE`):** Creates a cluster-portable `cwallet.sso`. **Mandatory** on shared ASM/ACFS so both `FINCORE1` and `FINCORE2` auto-open `CDB$ROOT` and all PDBs across restarts.
- **Local Auto-Login (`CREATE LOCAL AUTO_LOGIN KEYSTORE`):** Cryptographically locks `cwallet.sso` to the host where it ran. **Never use on shared ASM/ACFS in RAC**, or Node 2 fails all `CON_ID`s with `ORA-28353` / `ORA-28365`.

### 1.6 Pre-Flight Verification Commands

```sql
-- Connect to CDB$ROOT on Node 1 as SYSKM or SYSDBA
ALTER SESSION SET CONTAINER = CDB$ROOT;
SELECT instance_name, host_name, status FROM gv$instance ORDER BY inst_id;
SELECT dbid, name, db_unique_name, cdb, open_mode FROM v$database;
SELECT con_id, name, open_mode, restricted FROM v$pdbs ORDER BY con_id;
SHOW PARAMETER compatible;
SHOW PARAMETER wallet_root;
SHOW PARAMETER tde_configuration;
```

Verify `V$DATABASE.CDB = 'YES'` and `COMPATIBLE >= 11.2.0.2` (`19.0.0.0` standard in 19c). Verify OS prerequisites on **both** RAC nodes (`exa1dbadm01` and `exa1dbadm02`):

```bash
grep -iE "ENCRYPTION_WALLET_LOCATION|WALLET_LOCATION" $ORACLE_HOME/network/admin/sqlnet.ora $TNS_ADMIN/sqlnet.ora 2>/dev/null
mkdir -p /u01/app/oracle/admin/FINCORE_P/tde_backups
chmod 700 /u01/app/oracle/admin/FINCORE_P/tde_backups
```

---

## 2. Step-by-Step United Mode Deployment

### Option A: Shared ASM Keystore Setup (`+DATA/FINCORE_P/wallet`)

#### Step A1: Pre-create ASM Directory Hierarchy (as `grid` or ASM-privileged user)
```bash
asmcmd mkdir +DATA/FINCORE_P/wallet
asmcmd mkdir +DATA/FINCORE_P/wallet/tde
asmcmd ls -l +DATA/FINCORE_P/wallet
```

#### Step A2: Configure `WALLET_ROOT` in `CDB$ROOT` SPFILE & Restart RAC
```sql
ALTER SESSION SET CONTAINER = CDB$ROOT;
ALTER SYSTEM SET WALLET_ROOT = '+DATA/FINCORE_P/wallet' SCOPE = SPFILE SID = '*';
```

```bash
srvctl stop database -db FINCORE_P
srvctl start database -db FINCORE_P
srvctl status database -db FINCORE_P
```

---

### Option B: Shared ACFS Keystore Setup (`/acfs_tde/FINCORE_P/wallet`)

#### Step B1: Verify ACFS Mount & Create Directory Tree on Node 1 (as `oracle`)
```bash
srvctl status filesystem -volume vol_tde -diskgroup DATA
df -h /acfs_tde

mkdir -p /acfs_tde/FINCORE_P/wallet/tde
chmod 700 /acfs_tde/FINCORE_P/wallet /acfs_tde/FINCORE_P/wallet/tde
```

#### Step B2: Configure `WALLET_ROOT` in `CDB$ROOT` SPFILE & Restart RAC
```sql
ALTER SESSION SET CONTAINER = CDB$ROOT;
ALTER SYSTEM SET WALLET_ROOT = '/acfs_tde/FINCORE_P/wallet' SCOPE = SPFILE SID = '*';
```

```bash
srvctl stop database -db FINCORE_P
srvctl start database -db FINCORE_P
```

---

### Common Steps (Both ASM and ACFS After Restart)

#### Step 3: Set `TDE_CONFIGURATION` & `ENCRYPT_NEW_TABLESPACES` in `CDB$ROOT`
```sql
ALTER SESSION SET CONTAINER = CDB$ROOT;
SHOW PARAMETER wallet_root;

ALTER SYSTEM SET TDE_CONFIGURATION = 'KEYSTORE_CONFIGURATION=FILE' SCOPE = BOTH SID = '*';
ALTER SYSTEM SET ENCRYPT_NEW_TABLESPACES = ALWAYS SCOPE = BOTH SID = '*';
```

#### Step 4: Open All User PDBs & Create Software Keystore (`ewallet.p12`)
Run from **Node 1 (`FINCORE1`)** inside `CDB$ROOT` as `SYSKM`:

```sql
ALTER SESSION SET CONTAINER = CDB$ROOT;
-- Open all user PDBs across RAC before key activation so none remain MOUNTED/skipped!
ALTER PLUGGABLE DATABASE ALL OPEN INSTANCES = ALL;
ALTER PLUGGABLE DATABASE ALL SAVE STATE INSTANCES = ALL;

ADMINISTER KEY MANAGEMENT CREATE KEYSTORE IDENTIFIED BY "Str0ng_Swiss_TDE_Pwd#2026";
```

#### Step 5: Open the Password-Protected Keystore Across All Containers
```sql
ALTER SESSION SET CONTAINER = CDB$ROOT;
ADMINISTER KEY MANAGEMENT SET KEYSTORE OPEN
  IDENTIFIED BY "Str0ng_Swiss_TDE_Pwd#2026"
  CONTAINER = ALL;
```

#### Step 6: Activate Distinct Master Encryption Keys Across `CDB$ROOT` & All Open PDBs
```sql
ALTER SESSION SET CONTAINER = CDB$ROOT;
ADMINISTER KEY MANAGEMENT SET KEY
  IDENTIFIED BY "Str0ng_Swiss_TDE_Pwd#2026"
  WITH BACKUP USING 'init_cdb_mek_2026'
  CONTAINER = ALL;
```

> **Note on `PDB$SEED` (`CON_ID = 2`):** `PDB$SEED` remains `READ ONLY` by default. Any **new** PDB subsequently created from `PDB$SEED` must receive its own MEK via `ALTER SESSION SET CONTAINER = <new_pdb>; ADMINISTER KEY MANAGEMENT SET KEY ...` (or `CONTAINER = ALL`) before encrypting tablespaces, otherwise that new PDB's `CON_ID` shows `OPEN_NO_MASTER_KEY`.

#### Step 7: Create Cluster-Portable Standard Auto-Login Keystore (`cwallet.sso`)
Strictly **omit `LOCAL`** on shared ASM/ACFS:

```sql
ALTER SESSION SET CONTAINER = CDB$ROOT;
ADMINISTER KEY MANAGEMENT CREATE AUTO_LOGIN KEYSTORE
  FROM KEYSTORE IDENTIFIED BY "Str0ng_Swiss_TDE_Pwd#2026";
```

#### Step 8: Synchronize Auto-Login Across All RAC Instances
Bounce Node 2 (`FINCORE2`) rolling (and Node 1 if transitioning from `PASSWORD` to `AUTOLOGIN` cleanly) so every RAC node opens all containers in `OPEN_AUTOLOGIN`:

```bash
srvctl stop instance -db FINCORE_P -instance FINCORE2
srvctl start instance -db FINCORE_P -instance FINCORE2
```

#### Step 9: Take an Explicit Off-Cluster Backup & Configure `SYSKM` Separation of Duties
```sql
ALTER SESSION SET CONTAINER = CDB$ROOT;
ADMINISTER KEY MANAGEMENT BACKUP KEYSTORE
  USING 'post_cdb_baseline'
  FORCE KEYSTORE
  IDENTIFIED BY "Str0ng_Swiss_TDE_Pwd#2026"
  TO '/u01/app/oracle/admin/FINCORE_P/tde_backups';

-- Grant common key-custodian privilege (never SYSDBA) across CDB & all PDBs
CREATE USER c##tde_custodian IDENTIFIED BY "Cust0dian_Vault#2026" CONTAINER = ALL;
GRANT SYSKM TO c##tde_custodian CONTAINER = ALL;
```

---

## 3. Mandatory Multitenant Verification Gates

Execute from `CDB$ROOT` after setup:

```sql
SET LINESIZE 220 PAGESIZE 80
COL wrl_type FORMAT A8
COL wrl_parameter FORMAT A42
COL status FORMAT A20
COL wallet_type FORMAT A14
COL keystore_mode FORMAT A12

-- Gate 1: Every RAC node and every CON_ID must report OPEN with expected KEYSTORE_MODE
SELECT inst_id, con_id, wrl_type, wrl_parameter, status, wallet_type, keystore_mode
FROM gv$encryption_wallet
ORDER BY con_id, inst_id;

-- Gate 2: Distinct active MEK per CON_ID (CDB$ROOT + every open RW PDB)
COL key_id FORMAT A54
SELECT con_id, key_id, tag, creation_time, activation_time, origin, backed_up
FROM v$encryption_keys
ORDER BY con_id, activation_time DESC;

-- Gate 3: Cross-check PDB names and open modes
SELECT con_id, name, open_mode, restricted FROM v$pdbs ORDER BY con_id;
```

**Expected Output Criteria:**
1. `GV$ENCRYPTION_WALLET` ordered by `CON_ID, INST_ID` returns rows for `INST_ID = 1, 2` across `CON_ID = 1, 2, 3, 4, 5` with **zero** `CLOSED`, `NOT_AVAILABLE`, or `OPEN_NO_MASTER_KEY` on user PDBs.
2. `KEYSTORE_MODE` reports `NONE` for `CON_ID = 1` (`CDB$ROOT`) and `UNITED` for all user PDBs (`CON_ID >= 3`).
3. `WALLET_TYPE` reports `AUTOLOGIN` uniformly across all instances and containers.
4. `V$ENCRYPTION_KEYS` displays a distinct active `KEY_ID` (`BACKED_UP = 'YES'`) for `CON_ID = 1` and each open RW PDB.

---

## 4. Rollback & Contingency Notes

- **Before any tablespace or column is encrypted in any container:** Removing `TDE_CONFIGURATION` and `WALLET_ROOT` from SPFILE (`ALTER SYSTEM RESET WALLET_ROOT SCOPE = SPFILE SID = '*';`), restarting the CDB, and archiving unused wallet files reverts cleanly.
- **Once ANY tablespace or column is encrypted in `CDB$ROOT` or any PDB:** **NEVER delete `ewallet.p12` or off-cluster backups.** Historical redo, archived logs, and RMAN PDB backups depend on every historical `KEY_ID` across the full Swiss FINMA retention window (often 7–10 years).
