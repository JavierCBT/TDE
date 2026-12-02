# Runbook 02: Multitenant Data Guard TDE Keystore Sync, Rekey & PDB Provisioning

> **Target Topology:** 19c Multitenant Primary Exadata RAC (`FINCORE_P`) -> Physical Standby Exadata RAC (`FINCORE_S`)  
> **Containers:** `CDB$ROOT` (`CON_ID = 1`) + United PDBs (`PDB_PAYMENTS`, `PDB_WEALTH`, `PDB_RISK`, plus new PDB provisioning)  
> **Keystore Modes Covered:** Shared File-Based (`ASM` / `ACFS`) and Centralized (`Oracle Key Vault`)  
> **Critical Risk Mitigated:** `ORA-28374: typed master key not found in wallet` halting `MRP0`  

---

## 1. Multitenant Redo Mechanics: Why Redo Never Ships MEKs

When a DBA runs `ADMINISTER KEY MANAGEMENT SET KEY ... CONTAINER = ALL` on `FINCORE_P`—or creates/plugs a new PDB and activates its Master Encryption Key (MEK)—Oracle:
1. Generates new MEK `KEY_ID`(s) inside Primary's keystore (one for `CDB$ROOT` and one for each open RW PDB, or one for the newly provisioned PDB).
2. Writes **key-change metadata markers** (identifying each container's new `KEY_ID`) into the CDB redo stream—**never the plaintext or wrapped MEK bytes**, preserving separation between redo/archive storage and cryptographic keys.
3. On Physical Standby (`FINCORE_S`), `MRP0` reads the key-change redo marker for that `CON_ID` and immediately looks up the exact `KEY_ID` in Standby's active keystore.
4. **If Standby's keystore lacks that `KEY_ID`**, `MRP0` terminates instantly with:
   ```text
   ORA-28374: typed master key not found in wallet
   MRP0: Background Media Recovery terminated with error 28374
   ```

### File-Based Keystore vs. OKV Behavior on Data Guard
- **File-Based (`ASM` / `ACFS`):** You **MUST** pause `MRP0` (`APPLY-OFF`), run `SET KEY ... CONTAINER = ALL` (or provision/key the new PDB) on Primary, copy/merge the updated `ewallet.p12` and `cwallet.sso` into Standby `$WALLET_ROOT/tde/`, refresh Standby's wallet cache, and **only then** resume `MRP0` (`APPLY-ON`).
- **Oracle Key Vault (`OKV`):** Both `FINCORE_P` and `FINCORE_S` RAC nodes are enrolled into the **same OKV Virtual Wallet (`FINCORE_TDE_WALLET`)**. Any MEK rotation (`SET KEY ... CONTAINER = ALL`) or new PDB key created on Primary is saved centrally in OKV; Standby `MRP0` pulls the new `KEY_ID` transparently over KMIP/TLS (`port 5696`) with **zero** manual file transfers and **zero** `MRP0` pauses.

---

## 2. Pre-Flight Synchronization & Per-`CON_ID` Parity Check

Run on **both** Primary (`FINCORE_P`) and Standby (`FINCORE_S`) in `CDB$ROOT`:

```sql
ALTER SESSION SET CONTAINER = CDB$ROOT;
SELECT db_unique_name, database_role, open_mode, switchover_status, cdb FROM v$database;
SELECT con_id, name, open_mode, restricted FROM v$pdbs ORDER BY con_id;

-- Mandatory cluster & container wallet audit (ordered by CON_ID, INST_ID)
SELECT inst_id, con_id, wrl_type, wrl_parameter, status, wallet_type, keystore_mode
FROM gv$encryption_wallet
ORDER BY con_id, inst_id;

-- Compare MEKs across every CON_ID between Primary and Standby
SELECT con_id, key_id, tag, creation_time, activation_time, origin
FROM v$encryption_keys
ORDER BY con_id, activation_time DESC;
```

Verify Data Guard Broker health:

```bash
dgmgrl /
DGMGRL> SHOW CONFIGURATION;
DGMGRL> SHOW DATABASE VERBOSE 'FINCORE_S';
```

---

## 3. Initial Physical Standby Setup (Multitenant)

When instantiating `FINCORE_S` for a TDE-enabled Multitenant Primary (`FINCORE_P`):

1. Set CDB parameters on Standby SPFILE (`SID = '*'`):
   ```sql
   ALTER SESSION SET CONTAINER = CDB$ROOT;
   ALTER SYSTEM SET WALLET_ROOT = '/acfs_tde/FINCORE_S/wallet' SCOPE = SPFILE SID = '*';
   ALTER SYSTEM SET TDE_CONFIGURATION = 'KEYSTORE_CONFIGURATION=FILE' SCOPE = SPFILE SID = '*';
   ALTER SYSTEM SET STANDBY_FILE_MANAGEMENT = AUTO SCOPE = SPFILE SID = '*';
   ```
   *(For ASM, use `WALLET_ROOT = '+DATA/FINCORE_S/wallet'` and pre-create `+DATA/FINCORE_S/wallet/tde` via `asmcmd mkdir`.)*
2. Copy `ewallet.p12` and `cwallet.sso` from Primary `$WALLET_ROOT/tde/` to Standby `$WALLET_ROOT/tde/` (if any PDB runs in **Isolated Mode**, also replicate every `$WALLET_ROOT/<PDB_GUID>/tde/` directory!).
3. Restart Standby in `MOUNT` (or `READ ONLY` for Active Data Guard) so `WALLET_ROOT` initializes:
   ```bash
   srvctl stop database -db FINCORE_S
   srvctl start database -db FINCORE_S -startoption MOUNT
   ```
4. Verify `GV$ENCRYPTION_WALLET` (`INST_ID, CON_ID, STATUS, WALLET_TYPE, KEYSTORE_MODE ORDER BY CON_ID, INST_ID`) shows `OPEN` across all Standby RAC nodes before enabling `MRP0`.

---

## 4. Zero-Risk CDB-Wide MEK Rotation (`CONTAINER = ALL` on File Keystores)

Follow this exact sequence during quarterly MEK rotation on a file-based Multitenant Data Guard pair:

### Step 1: Pause Redo Apply on Standby (`FINCORE_S`)
Redo shipping (`RFS` -> Standby Redo Logs) continues uninterrupted; RPO remains protected while `MRP0` is paused:

```bash
dgmgrl / "EDIT DATABASE 'FINCORE_S' SET STATE='APPLY-OFF';"
```

### Step 2: Confirm All User PDBs on Primary Are `OPEN READ WRITE`
Never run `SET KEY ... CONTAINER = ALL` while an application PDB is `MOUNTED`—closed PDBs are skipped (`ORA-46663` / stale MEK):

```sql
ALTER SESSION SET CONTAINER = CDB$ROOT;
ALTER PLUGGABLE DATABASE ALL OPEN INSTANCES = ALL;
SELECT con_id, name, open_mode FROM v$pdbs ORDER BY con_id;
```

### Step 3: Rotate MEKs Across `CDB$ROOT` & All Open PDBs on Primary
```sql
ALTER SESSION SET CONTAINER = CDB$ROOT;
ADMINISTER KEY MANAGEMENT SET KEY
  FORCE KEYSTORE
  IDENTIFIED BY "Str0ng_Swiss_TDE_Pwd#2026"
  WITH BACKUP USING 'cdb_rekey_2026_q4'
  CONTAINER = ALL;
```

Verify the new `KEY_ID` generated for `CON_ID = 1` and each RW PDB (`CON_ID >= 3`):

```sql
SELECT con_id, key_id, tag, activation_time, backed_up
FROM v$encryption_keys
ORDER BY con_id, activation_time DESC;
```

### Step 4: Back Up Standby Wallet & Sync Updated `ewallet.p12` + `cwallet.sso`
```bash
# On ACFS:
ssh oracle@exa2dbadm01 "cp -p /acfs_tde/FINCORE_S/wallet/tde/* /u01/app/oracle/admin/FINCORE_S/tde_backups/"
scp /acfs_tde/FINCORE_P/wallet/tde/ewallet.p12 oracle@exa2dbadm01:/acfs_tde/FINCORE_S/wallet/tde/ewallet.p12
scp /acfs_tde/FINCORE_P/wallet/tde/cwallet.sso oracle@exa2dbadm01:/acfs_tde/FINCORE_S/wallet/tde/cwallet.sso
```

*(For ASM: back up Standby files first, extract Primary via `asmcmd cp`, `scp`, `asmcmd rm` stale Standby ASM files, and `asmcmd cp` updated files into `+DATA/FINCORE_S/wallet/tde/`.)*

### Step 5: Reload Standby Wallet Cache & Verify New `KEY_ID`s Before `APPLY-ON`
If Standby already had `cwallet.sso` open in SGA memory and `V$ENCRYPTION_KEYS` does not yet display the newly rotated `KEY_ID`s, refresh Standby's wallet cache (rolling bounce if `AUTOLOGIN` prevents explicit close, or `SET KEYSTORE CLOSE/OPEN ... CONTAINER = ALL` for password mode):

```sql
-- If password-protected (no cwallet.sso) on Standby CDB$ROOT:
ALTER SESSION SET CONTAINER = CDB$ROOT;
ADMINISTER KEY MANAGEMENT SET KEYSTORE CLOSE IDENTIFIED BY "Str0ng_Swiss_TDE_Pwd#2026" CONTAINER = ALL;
ADMINISTER KEY MANAGEMENT SET KEYSTORE OPEN IDENTIFIED BY "Str0ng_Swiss_TDE_Pwd#2026" CONTAINER = ALL;

-- Confirm every new KEY_ID appears on Standby BEFORE resuming MRP0:
SELECT con_id, key_id, activation_time FROM v$encryption_keys ORDER BY con_id, activation_time DESC;
```

### Step 6: Resume Redo Apply (`APPLY-ON`)
```bash
dgmgrl / "EDIT DATABASE 'FINCORE_S' SET STATE='APPLY-ON';"
dgmgrl / "SHOW CONFIGURATION;"
```

---

## 5. Provisioning New Encrypted PDBs on Primary (Data Guard Impact)

### Case A: Creating a New PDB From `PDB$SEED` (`STANDBYS = ALL`)
1. **If using OKV:** Run `CREATE PLUGGABLE DATABASE pdb_treasury ...` -> `ALTER PLUGGABLE DATABASE pdb_treasury OPEN INSTANCES = ALL;` -> `ALTER SESSION SET CONTAINER = pdb_treasury; ADMINISTER KEY MANAGEMENT SET KEY FORCE KEYSTORE IDENTIFIED BY "<okv_pwd>";` (note: inside an individual PDB, omit `CONTAINER = ALL`!). Standby `MRP0` pulls the new `KEY_ID` from OKV automatically!
2. **If using File-Based Keystores (`ASM`/`ACFS`):**
   - Pause Standby `MRP0` (`APPLY-OFF`) **first**.
   - Create and open `PDB_TREASURY` on Primary, then switch into `PDB_TREASURY` and activate its MEK:
     ```sql
     ALTER SESSION SET CONTAINER = pdb_treasury;
     ADMINISTER KEY MANAGEMENT SET KEY
       FORCE KEYSTORE IDENTIFIED BY "Str0ng_Swiss_TDE_Pwd#2026"
       WITH BACKUP USING 'init_pdb_treasury';
     ```
   - Sync updated `ewallet.p12` and `cwallet.sso` to Standby, reload Standby wallet cache, confirm `CON_ID` parity in `V$ENCRYPTION_KEYS`, and resume `APPLY-ON`.

### Case B: Remote DB-Link Clone / Unplugged Plug-In Into Data Guard Primary
When cloning over a DB link (`CREATE PLUGGABLE DATABASE ... FROM ...@dblink KEYSTORE IDENTIFIED BY ...`) or plugging an XML PDB into a Data Guard Primary:
- Datafiles copied over a DB link or plugged from external storage are **not** inside Primary's redo stream! Without `STANDBY_PDB_SOURCE_FILE_DBLINK`, Standby `MRP0` fails with missing files (`ORA-01274`).
- **Safe Tier-1 Procedure (`STANDBYS = NONE`):**
  1. On Primary: `CREATE PLUGGABLE DATABASE pdb_treasury FROM src@link KEYSTORE IDENTIFIED BY "Str0ng_Swiss_TDE_Pwd#2026" STANDBYS = NONE;`
  2. Open `pdb_treasury` on Primary.
  3. On File-Based Standby: sync updated `ewallet.p12` + `cwallet.sso` to Standby (not needed for shared OKV).
  4. On Standby via RMAN: restore datafiles from Primary service (`RESTORE PLUGGABLE DATABASE pdb_treasury FROM SERVICE FINCORE_P;`), enable PDB recovery (`ALTER PLUGGABLE DATABASE pdb_treasury ENABLE RECOVERY;` in Standby `CDB$ROOT`), and restart `MRP0`.

---

## 6. Emergency Recovery: `ORA-28374` Halted `MRP0`

If a DBA created/keyed a new PDB or ran `SET KEY ... CONTAINER = ALL` on Primary without pausing Standby first:

1. **Confirm `APPLY-OFF` in Broker & Identify Missing `CON_ID` / `KEY_ID`:**
   ```bash
   dgmgrl / "EDIT DATABASE 'FINCORE_S' SET STATE='APPLY-OFF';"
   ```
   ```sql
   -- Compare Primary vs Standby V$ENCRYPTION_KEYS by CON_ID:
   SELECT con_id, key_id, tag, activation_time FROM v$encryption_keys ORDER BY con_id, activation_time DESC;
   ```
2. **Back Up Standby Wallet & Run Non-Destructive `MERGE KEYSTORE` in Standby `CDB$ROOT`:**
   ```sql
   ALTER SESSION SET CONTAINER = CDB$ROOT;
   ADMINISTER KEY MANAGEMENT MERGE KEYSTORE '/tmp/pri_tde_stage'
     IDENTIFIED BY "Str0ng_Swiss_TDE_Pwd#2026"
     INTO EXISTING KEYSTORE '/acfs_tde/FINCORE_S/wallet/tde'
     IDENTIFIED BY "Str0ng_Swiss_TDE_Pwd#2026"
     WITH BACKUP USING 'merge_after_28374';
   ```
3. **Refresh `cwallet.sso` (Omit `LOCAL`), Reload Standby Instances, and Verify:**
   ```sql
   ALTER SESSION SET CONTAINER = CDB$ROOT;
   ADMINISTER KEY MANAGEMENT CREATE AUTO_LOGIN KEYSTORE
     FROM KEYSTORE '/acfs_tde/FINCORE_S/wallet/tde'
     IDENTIFIED BY "Str0ng_Swiss_TDE_Pwd#2026";
   -- Rolling bounce Standby instances if cached SGA handle hasn't loaded new KEY_IDs
   SELECT inst_id, con_id, wrl_type, status, wallet_type, keystore_mode
   FROM gv$encryption_wallet
   ORDER BY con_id, inst_id;
   ```
4. **Resume `MRP0` & Confirm Catch-Up:**
   ```bash
   dgmgrl / "EDIT DATABASE 'FINCORE_S' SET STATE='APPLY-ON';"
   ```

---

## 7. Pre-Switchover & Failover Validation Checklist

- **100% Per-`CON_ID` Key Parity:** Every `KEY_ID` across `CDB$ROOT` and all PDBs on Primary exists on Standby (`V$ENCRYPTION_KEYS`).
- **Cluster-Wide Wallet Health:** `GV$ENCRYPTION_WALLET` (`ORDER BY con_id, inst_id`) shows `OPEN` across **all** Standby RAC nodes and **all** `CON_ID`s (for Active Data Guard reporting too).
- **Isolated PDBs (If Any):** Verify every `$WALLET_ROOT/<PDB_GUID>/tde/` directory is synchronized to Standby before switchover.
- **OKV Permissions:** Verify Standby RAC endpoints possess **Read / Modify** permissions on `FINCORE_TDE_WALLET` in OKV Console (never Read-Only!) so post-switchover `SET KEY ... CONTAINER = ALL` and new PDB provisioning succeed immediately.
- **SPFILE Parity:** Confirm `WALLET_ROOT`, `TDE_CONFIGURATION`, `ENCRYPT_NEW_TABLESPACES = ALWAYS`, and `STANDBY_FILE_MANAGEMENT = AUTO` match on both clusters.
