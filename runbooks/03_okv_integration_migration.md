# Runbook 03: Oracle Key Vault (OKV) Integration, Multitenant Cutover & Rollback

> **Target Topology:** 19c Multitenant Exadata RAC Primary (`FINCORE_P`) & Physical Standby (`FINCORE_S`) + HA OKV Cluster  
> **Keystore Scope:** United Mode across `CDB$ROOT` and all open PDBs (`PDB_PAYMENTS`, `PDB_WEALTH`, `PDB_RISK`)  
> **Migration Path:** Shared ASM/ACFS (`FILE`) -> `OKV|FILE` -> Centralized `OKV` (plus `tde_seps` auto-open & `FILE|OKV` rollback)  
> **Key Tools:** `okvclient.jar`, `root.sh`, `okvutil`, `ADMINISTER KEY MANAGEMENT ... CONTAINER = ALL`  

---

## 1. Multitenant OKV Architecture & `WALLET_ROOT` Layout

### 1.1 Subdirectory Layout Under `WALLET_ROOT`
Oracle 19c deterministically resolves directories relative to `WALLET_ROOT` configured in `CDB$ROOT` SPFILE:
- `$WALLET_ROOT/tde/` — United Mode software wallets (`ewallet.p12`, `cwallet.sso`)
- `$WALLET_ROOT/<PDB_GUID>/tde/` — Isolated Mode PDB wallets (if any PDB overrides `TDE_CONFIGURATION`)
- `$WALLET_ROOT/okv/` — Node-specific OKV endpoint config (`$WALLET_ROOT/okv/conf/okvclient.ora`), client certs, and persistent cache
- `$WALLET_ROOT/tde_seps/` — Node-local SEPS auto-login store (`cwallet.sso`) storing only `OKV_PASSWORD` for unattended restarts
- `/opt/oracle/extapi/64/hsm/oracle/1.0.0/liborapkcs.so` — OS-level PKCS#11 library deployed by OKV `root.sh` (note exact name: `liborapkcs.so`)

### 1.2 Why Each RAC Node Needs Node-Local `okv/` Under a Uniform POSIX `WALLET_ROOT`
- **ASM (`+DATA`) Catch:** Java/OKV tools (`okvclient.jar`, `okvutil`, `liborapkcs.so`) require POSIX storage and cannot read/write inside ASM (`+DATA`). If your legacy wallet lives in ASM, extract `ewallet.p12`/`cwallet.sso` with `asmcmd cp` and move `WALLET_ROOT` to a uniform POSIX path first.
- **Per-Node Endpoint Identity:** Every RAC compute node (`exa1dbadm01`, `exa1dbadm02`, `exa2dbadm01`, `exa2dbadm02`) has its own enrolled OKV endpoint identity and mutual-TLS client certificate. Never share a single `/okv` folder across nodes on ACFS! Instead, deploy `/u01/app/oracle/admin/FINCORE_P/wallet` identically on every node (`okv/` node-unique, `tde/` copied uniformly during migration, `tde_seps/` node-local).
- **United Mode Advantage in OKV:** Enrolling all 4 RAC nodes into **one shared OKV Virtual Wallet (`FINCORE_TDE_WALLET`)** stores `CDB$ROOT` and every PDB's historical + active MEKs in one HA-replicated vault—zero per-PDB endpoint configuration required.

---

## 2. Phase 1: Enroll All 4 RAC Endpoints & Install `liborapkcs.so`

Perform across **every Primary and Standby RAC node** (`exa1dbadm01`, `exa1dbadm02`, `exa2dbadm01`, `exa2dbadm02`):

### Step 1.1: Configure Shared Virtual Wallet & Endpoints in OKV Console
1. Create one **Virtual Wallet**: `FINCORE_TDE_WALLET`.
2. Register 4 unique Endpoints:
   - `FINCORE_P_NODE1` (`exa1dbadm01`), `FINCORE_P_NODE2` (`exa1dbadm02`)
   - `FINCORE_S_NODE1` (`exa2dbadm01`), `FINCORE_S_NODE2` (`exa2dbadm02`)
3. Grant **Read / Modify** privileges on `FINCORE_TDE_WALLET` to **all 4 endpoints** (critical so Standby promotes seamlessly during Data Guard switchover/failover!).
4. Download each node's unique `okvclient.jar` using its one-time enrollment token.

### Step 1.2: Install OKV Endpoint Client & Run `root.sh` on Each Node
On Primary nodes (`FINCORE_P` path shown; use `FINCORE_S` path on Standby nodes):

```bash
mkdir -p /u01/app/oracle/admin/FINCORE_P/wallet/okv /u01/app/oracle/admin/FINCORE_P/wallet/tde
chmod 700 /u01/app/oracle/admin/FINCORE_P/wallet /u01/app/oracle/admin/FINCORE_P/wallet/okv /u01/app/oracle/admin/FINCORE_P/wallet/tde

# Extract/install node-specific OKV endpoint package (prompts for OKV endpoint password)
java -jar okvclient.jar -d /u01/app/oracle/admin/FINCORE_P/wallet/okv -v
```

Run `root.sh` as **`root`** on **every** RAC node:

```bash
/u01/app/oracle/admin/FINCORE_P/wallet/okv/bin/root.sh

# Verify root:oinstall ownership and 755/644 permissions (NEVER 777—triggers ORA-28407!)
ls -ld /opt/oracle/extapi /opt/oracle/extapi/64/hsm/oracle/1.0.0
ls -la /opt/oracle/extapi/64/hsm/oracle/1.0.0/liborapkcs.so
```

### Step 1.3: Verify HA OKV Server List & Port `5696` Handshake
Inspect `$WALLET_ROOT/okv/conf/okvclient.ora` to confirm both Primary and Standby OKV servers (`SERVER=...`, `STANDBY_SERVER=...`) and `PKCS11_PERSISTENT_CACHE_TIMEOUT` are present, then verify handshake:

```bash
/u01/app/oracle/admin/FINCORE_P/wallet/okv/bin/okvutil list -v 2
```

---

## 3. Phase 2: Upload Existing CDB + PDB Software Wallet to OKV

From Primary Node 1 (`exa1dbadm01`), upload the full `ewallet.p12` containing `CDB$ROOT` and all PDB historical MEKs into `FINCORE_TDE_WALLET`:

```bash
# If migrating off ASM (+DATA), extract first with asmcmd cp to staging POSIX /tde on every node:
# asmcmd cp +DATA/FINCORE_P/wallet/tde/ewallet.p12 /u01/app/oracle/admin/FINCORE_P/wallet/tde/ewallet.p12
# asmcmd cp +DATA/FINCORE_P/wallet/tde/cwallet.sso /u01/app/oracle/admin/FINCORE_P/wallet/tde/cwallet.sso

/u01/app/oracle/admin/FINCORE_P/wallet/okv/bin/okvutil upload \
  -l /u01/app/oracle/admin/FINCORE_P/wallet/tde \
  -t WALLET \
  -g FINCORE_TDE_WALLET \
  -v 2

# Confirm all historical CDB & PDB keys uploaded cleanly
/u01/app/oracle/admin/FINCORE_P/wallet/okv/bin/okvutil list -g FINCORE_TDE_WALLET
```

*(Note: If any PDB operates in **Isolated Mode**, upload that isolated PDB's `$WALLET_ROOT/<PDB_GUID>/tde` wallet to its designated OKV virtual wallet as well, or unite it into `CDB$ROOT` before cutover.)*

---

## 4. Phase 3: Live Multitenant Migration (`FILE` -> `OKV|FILE` -> `OKV`)

### Step 4.1: Align `WALLET_ROOT` on POSIX Storage (If Migrating Off ASM)
Copy `ewallet.p12` and `cwallet.sso` to `/u01/app/oracle/admin/FINCORE_P/wallet/tde` on both Primary nodes (and `.../FINCORE_S/wallet/tde` on Standby nodes), update `WALLET_ROOT` in `CDB$ROOT`, and perform a rolling RAC bounce:

```sql
ALTER SESSION SET CONTAINER = CDB$ROOT;
ALTER SYSTEM SET WALLET_ROOT = '/u01/app/oracle/admin/FINCORE_P/wallet' SCOPE = SPFILE SID = '*';
```

```bash
srvctl stop instance -db FINCORE_P -instance FINCORE1
srvctl start instance -db FINCORE_P -instance FINCORE1
srvctl stop instance -db FINCORE_P -instance FINCORE2
srvctl start instance -db FINCORE_P -instance FINCORE2
```

### Step 4.2: Open All User PDBs & Switch to Hybrid `OKV|FILE`
**Critical Guardrail:** Ensure every RW user PDB is `OPEN READ WRITE` before running `SET KEY ... CONTAINER = ALL`, otherwise `MOUNTED` PDBs remain stuck on old `FILE` keys or enter `OPEN_NO_MASTER_KEY`!

```sql
ALTER SESSION SET CONTAINER = CDB$ROOT;
ALTER PLUGGABLE DATABASE ALL OPEN INSTANCES = ALL;

-- Set on both FINCORE_P and FINCORE_S:
ALTER SYSTEM SET TDE_CONFIGURATION = 'KEYSTORE_CONFIGURATION=OKV|FILE' SCOPE = BOTH SID = '*';
```

### Step 4.3: Force-Open OKV & Rotate MEKs Into OKV Across All Containers
Run on Primary Node 1 (`FINCORE1`) inside `CDB$ROOT`:

```sql
ALTER SESSION SET CONTAINER = CDB$ROOT;

-- 1. Open OKV keystore across CDB$ROOT and all United PDBs (FORCE KEYSTORE overrides active cwallet.sso)
ADMINISTER KEY MANAGEMENT SET KEYSTORE OPEN
  FORCE KEYSTORE
  IDENTIFIED BY "Okv_Endp0int_Pwd#2026"
  CONTAINER = ALL;

-- 2. Generate and activate new OKV-backed MEKs across CDB$ROOT and every open PDB
ADMINISTER KEY MANAGEMENT SET KEY
  FORCE KEYSTORE
  IDENTIFIED BY "Okv_Endp0int_Pwd#2026"
  WITH BACKUP USING 'pre_okv_cdb_cutover'
  CONTAINER = ALL;
```

### Step 4.4: Verify Standby `FINCORE_S` Pulls New OKV Keys Automatically
On Standby `FINCORE_S` (`CDB$ROOT`, already set to `OKV|FILE`):

```sql
ALTER SESSION SET CONTAINER = CDB$ROOT;
ADMINISTER KEY MANAGEMENT SET KEYSTORE OPEN
  FORCE KEYSTORE
  IDENTIFIED BY "Okv_Endp0int_Pwd#2026"
  CONTAINER = ALL;

SELECT inst_id, con_id, wrl_type, status, wallet_type, keystore_mode
FROM gv$encryption_wallet
ORDER BY con_id, inst_id;

SELECT con_id, key_id, origin, activation_time
FROM v$encryption_keys
ORDER BY con_id, activation_time DESC;
```

Standby immediately sees every new `CON_ID` MEK (`ORIGIN = 'OKV'`) with zero `scp` or `asmcmd` file transfers!

### Step 4.5: Finalize Compliance Posture: Pure `OKV` vs. `OKV|FILE` + `tde_seps` Auto-Open
- **Option A — Strict Pure `OKV` (Zero local credentials on DB host):**
  ```sql
  ALTER SESSION SET CONTAINER = CDB$ROOT;
  ALTER SYSTEM SET TDE_CONFIGURATION = 'KEYSTORE_CONFIGURATION=OKV' SCOPE = BOTH SID = '*';
  ```
  Requires SYSKM manual open (`SET KEYSTORE OPEN IDENTIFIED BY "<okv_pwd>" CONTAINER = ALL`) after DB restarts.
- **Option B — Unattended RAC Auto-Open via Node-Local SEPS (Keep `OKV|FILE`):**
  Archive/remove `ewallet.p12`/`cwallet.sso` from `/tde` (after verifying every historical key is safely inside OKV!), create `/tde_seps` (`chmod 700`) on **each** RAC node, and store only the endpoint credential secret:
  ```sql
  -- Execute locally on EVERY Primary and Standby RAC node in CDB$ROOT:
  ALTER SESSION SET CONTAINER = CDB$ROOT;
  ADMINISTER KEY MANAGEMENT ADD SECRET 'Okv_Endp0int_Pwd#2026'
    FOR CLIENT 'OKV_PASSWORD'
    TO LOCAL AUTO_LOGIN KEYSTORE '/u01/app/oracle/admin/FINCORE_P/wallet/tde_seps';

  -- Open OKV seamlessly across CDB$ROOT and all PDBs without typing the password:
  ADMINISTER KEY MANAGEMENT SET KEYSTORE OPEN
    FORCE KEYSTORE
    IDENTIFIED BY EXTERNAL STORE
    CONTAINER = ALL;
  ```

---

## 5. Verification Gate (Primary & Standby)

```sql
ALTER SESSION SET CONTAINER = CDB$ROOT;

SELECT inst_id, con_id, wrl_type, wrl_parameter, status, wallet_type, keystore_mode
FROM gv$encryption_wallet
ORDER BY con_id, inst_id;

SELECT con_id, key_id, origin, activation_time
FROM v$encryption_keys
ORDER BY con_id, activation_time DESC;
```

Confirm every `INST_ID` (`1, 2`) and every open `CON_ID` (`1, 3, 4, 5`) reports `WRL_TYPE = 'OKV'`, `STATUS = 'OPEN'`, and `KEYSTORE_MODE = 'UNITED'` (for PDBs) / `'NONE'` (for `CDB$ROOT`).

---

## 6. Emergency Rollback: Reverse Migration (`OKV` -> `FILE|OKV` -> `FILE`)

If OKV must be decommissioned or rolled back under emergency change control:

1. **Pause Standby Redo Apply (`APPLY-OFF`) First:**
   ```bash
   dgmgrl / "EDIT DATABASE 'FINCORE_S' SET STATE='APPLY-OFF';"
   ```
2. **Ensure All User PDBs on Primary Are `OPEN READ WRITE`:**
   *(If a PDB is `MOUNTED` during reverse migration, it will NOT receive a file-based MEK and will fail with `OPEN_NO_MASTER_KEY` / `ORA-28374` when later opened!)*
   ```sql
   ALTER SESSION SET CONTAINER = CDB$ROOT;
   ALTER PLUGGABLE DATABASE ALL OPEN INSTANCES = ALL;
   ```
3. **Execute `REVERSE MIGRATE` Across All Containers (`CONTAINER = ALL`):**
   ```sql
   ALTER SESSION SET CONTAINER = CDB$ROOT;
   ALTER SYSTEM SET TDE_CONFIGURATION = 'KEYSTORE_CONFIGURATION=FILE|OKV' SCOPE = BOTH SID = '*';

   ADMINISTER KEY MANAGEMENT SET ENCRYPTION KEY
     IDENTIFIED BY "Str0ng_Swiss_TDE_Pwd#2026"
     FORCE KEYSTORE
     REVERSE MIGRATE USING "Okv_Endp0int_Pwd#2026"
     WITH BACKUP USING 'reverse_cdb_from_okv'
     CONTAINER = ALL;
   ```
4. **Download Full Historical Key Chain From OKV (If Any Keys Were Born in OKV):**
   Ensure historical `KEY_ID`s created while on OKV exist in local `ewallet.p12` (via `okvutil download` / `MERGE KEYSTORE` if needed for old RMAN restores), recreate standard `cwallet.sso` (`CREATE AUTO_LOGIN KEYSTORE` omitting `LOCAL`), copy updated `ewallet.p12` + `cwallet.sso` to Standby `$WALLET_ROOT/tde`, switch both Primary and Standby to `KEYSTORE_CONFIGURATION=FILE`, verify `GV$ENCRYPTION_WALLET` across all `CON_ID, INST_ID`, and resume `APPLY-ON`!
