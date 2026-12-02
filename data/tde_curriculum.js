/**
 * Oracle 19c Multitenant (CDB/PDB) TDE on Exadata RAC + Data Guard + OKV Curriculum Dataset
 * Pure global JS object for zero-dependency file:// execution.
 */
window.TDE_CURRICULUM = {
  meta: {
    title: "Oracle 19c Multitenant TDE // Exadata Interview & Operations Lab",
    subtitle: "CDB/PDB (United & Isolated Modes) · Exadata RAC (ASM/ACFS) · Data Guard · Oracle Key Vault",
    environment: {
      primaryDb: "FINCORE_P (19c CDB RAC: FINCORE1, FINCORE2 | CDB$ROOT + PDB_PAYMENTS, PDB_WEALTH, PDB_RISK)",
      standbyDb: "FINCORE_S (19c CDB RAC Physical Standby: FINCORS1, FINCORS2)",
      release: "Oracle Database 19c (19.x) Multitenant (V$DATABASE.CDB = YES)",
      okvCluster: "OKV Primary/Standby HA Pair (Port 5696 KMIP/TLS · United Mode)"
    }
  },

  unitedVsIsolated: {
    title: "United Mode vs. Isolated Mode Keystore Architecture (Oracle 19c Multitenant)",
    subtitle: "How WALLET_ROOT, TDE_CONFIGURATION, and GV$ENCRYPTION_WALLET.KEYSTORE_MODE govern CDB$ROOT and PDBs across Exadata RAC & OKV",
    recommendation: "Tier-1 Swiss Banking Standard (UBS Pattern): Deploy United Mode with Oracle Key Vault (OKV) as the baseline for high-density Exadata CDBs (uniform automation, single HA key vault endpoint per RAC node, zero file sprawl). Reserve Isolated Mode strictly for legally ring-fenced tenant PDBs requiring distinct key-custodian separation or independent OKV virtual wallets.",
    united: {
      modeName: "United Mode (CDB Shared Keystore)",
      badge: "Recommended Default",
      storagePath: "$WALLET_ROOT/tde/ewallet.p12 + cwallet.sso (or single shared OKV Virtual Wallet FINCORE_TDE_WALLET)",
      configScope: "WALLET_ROOT and TDE_CONFIGURATION set once at CDB$ROOT; PDBs inherit CDB configuration with zero per-PDB TDE_CONFIGURATION override.",
      keystoreModeView: "CDB$ROOT (CON_ID=1): NONE | PDBs (CON_ID>=3): UNITED",
      lifecycleScope: "Managed centrally from CDB$ROOT using CONTAINER = ALL (SET KEYSTORE OPEN / SET KEY). Each PDB still gets its own unique MEK (KEY_ID) inside the single shared keystore.",
      okvMapping: "All RAC nodes enroll into ONE OKV Virtual Wallet (FINCORE_TDE_WALLET) holding CDB$ROOT and all PDB MEKs; zero per-PDB OKV provisioning."
    },
    isolated: {
      modeName: "Isolated Mode (Per-PDB Dedicated Keystore)",
      badge: "Strict Tenant Separation",
      storagePath: "$WALLET_ROOT/<PDB_GUID>/tde/ewallet.p12 (or dedicated PDB OKV wallet / credentials)",
      configScope: "WALLET_ROOT set at CDB$ROOT; target PDB overrides TDE_CONFIGURATION locally via ALTER SESSION SET CONTAINER = <pdb>; ALTER SYSTEM SET TDE_CONFIGURATION='...' SCOPE=BOTH.",
      keystoreModeView: "CDB$ROOT (CON_ID=1): NONE | Isolated PDB: ISOLATED",
      lifecycleScope: "Managed exclusively inside ALTER SESSION SET CONTAINER = <pdb>. Root CONTAINER = ALL operations skip isolated keystores—PDB custodian opens, backs up, and rotates keys independently.",
      okvMapping: "Requires dedicated virtual wallet / secret isolation per isolated PDB (higher OKV/wallet administration & backup overhead across RAC & Data Guard)."
    },
    comparisonRows: [
      {
        dimension: "Physical Keystore Location",
        united: "$WALLET_ROOT/tde/ (shared ASM/ACFS or single OKV Virtual Wallet)",
        isolated: "$WALLET_ROOT/<PDB_GUID>/tde/ (or dedicated per-PDB OKV wallet)"
      },
      {
        dimension: "GV$ENCRYPTION_WALLET.KEYSTORE_MODE",
        united: "CON_ID = 1 shows NONE; open PDBs (CON_ID >= 3) show UNITED",
        isolated: "CON_ID = 1 shows NONE; isolated PDB shows ISOLATED"
      },
      {
        dimension: "Unique Master Encryption Key per PDB?",
        united: "Yes — each PDB owns a distinct KEY_ID inside the shared keystore",
        isolated: "Yes — each PDB owns a distinct KEY_ID inside its own separate keystore"
      },
      {
        dimension: "Password & Key Custodian Boundary",
        united: "Single CDB keystore password / OKV virtual wallet RBAC",
        isolated: "Independent per-PDB wallet password / independent PDB key custodian"
      },
      {
        dimension: "CDB-Wide Operations (CONTAINER = ALL)",
        united: "Opens/rotates CDB$ROOT and all open READ WRITE PDBs together",
        isolated: "Does NOT open or rotate isolated PDBs (must target PDB directly)"
      },
      {
        dimension: "Unplug / Plug Key Mobility",
        united: "Must EXPORT ENCRYPTION KEYS inside source PDB and IMPORT inside target PDB (unless sharing same OKV virtual wallet)",
        isolated: "Still uses EXPORT/IMPORT ENCRYPTION KEYS (or moves PDB GUID keystore + XML), then sets PDB TDE_CONFIGURATION"
      },
      {
        dimension: "Online Mode Conversion (19.11+ / 19.14+)",
        united: "Isolate PDB: ADMINISTER KEY MANAGEMENT FORCE ISOLATE KEYSTORE ... FROM ROOT KEYSTORE",
        isolated: "Consolidate to United: ADMINISTER KEY MANAGEMENT UNITE KEYSTORE ... WITH ROOT KEYSTORE"
      }
    ]
  },

  architectureStages: [
    {
      id: "stage-1",
      stageNumber: 1,
      title: "Multitenant Parameter Foundation & United Mode",
      shortLabel: "1. CDB/PDB Parameters",
      badge: "SPFILE · United Mode",
      summary: "Confirm Multitenant CDB=YES, replace legacy sqlnet.ora ENCRYPTION_WALLET_LOCATION with SPFILE WALLET_ROOT and TDE_CONFIGURATION in CDB$ROOT, and establish United Mode across all RAC instances.",
      rationale: "Setting WALLET_ROOT and TDE_CONFIGURATION in CDB$ROOT SPFILE (SID='*') eliminates per-node sqlnet.ora drift across Exadata compute nodes and sets United Mode as the cluster-wide default for CDB$ROOT and all PDBs—while preserving the option to isolate a specific tenant PDB via PDB-scoped TDE_CONFIGURATION.",
      activeNodes: ["pri-rac", "pri-spfile"],
      activeLinks: ["link-pri-wallet"],
      flowTag: "Verify CDB=YES -> WALLET_ROOT (Static in CDB$ROOT) -> RAC Bounce -> TDE_CONFIGURATION=FILE (United Mode)",
      commands: [
        {
          label: "1. Confirm Multitenant CDB Baseline & Existing PDBs",
          lang: "sql",
          code: `ALTER SESSION SET CONTAINER = CDB$ROOT;\nSELECT db_unique_name, cdb, open_mode FROM v$database;\nSELECT con_id, name, open_mode, restricted FROM v$pdbs ORDER BY con_id;\nSHOW PARAMETER compatible;`
        },
        {
          label: "2. Set WALLET_ROOT (Static) in CDB$ROOT SPFILE Across RAC",
          lang: "sql",
          code: `ALTER SESSION SET CONTAINER = CDB$ROOT;\n-- Option A: Shared ACFS path (POSIX-friendly for future OKV transition)\nALTER SYSTEM SET WALLET_ROOT = '/acfs_tde/FINCORE_P/wallet' SCOPE = SPFILE SID = '*';\n\n-- Option B: Shared ASM path (pre-create +DATA/FINCORE_P/wallet/tde via asmcmd first)\n-- ALTER SYSTEM SET WALLET_ROOT = '+DATA/FINCORE_P/wallet' SCOPE = SPFILE SID = '*';`
        },
        {
          label: "3. Restart Primary RAC CDB & Enable United Mode TDE_CONFIGURATION",
          lang: "bash",
          code: `srvctl stop database -db FINCORE_P\nsrvctl start database -db FINCORE_P\n\n# In SQL*Plus connected to CDB$ROOT after restart:\nALTER SESSION SET CONTAINER = CDB$ROOT;\nALTER SYSTEM SET TDE_CONFIGURATION = 'KEYSTORE_CONFIGURATION=FILE' SCOPE = BOTH SID = '*';\nALTER SYSTEM SET ENCRYPT_NEW_TABLESPACES = ALWAYS SCOPE = BOTH SID = '*';`
        }
      ],
      verification: {
        label: "Verify CDB SPFILE Parameters & Wallet View Across Cluster",
        sql: `SELECT inst_id, con_id, name, value\nFROM gv$parameter\nWHERE name IN ('wallet_root', 'tde_configuration', 'encrypt_new_tablespaces', 'compatible')\nORDER BY name, con_id, inst_id;\n\nSELECT inst_id, con_id, wrl_type, wrl_parameter, status, wallet_type, keystore_mode\nFROM gv$encryption_wallet\nORDER BY con_id, inst_id;`,
        expected: "Both FINCORE1 and FINCORE2 show identical WALLET_ROOT, KEYSTORE_CONFIGURATION=FILE, and ENCRYPT_NEW_TABLESPACES=ALWAYS; GV$ENCRYPTION_WALLET returns rows per CON_ID and INST_ID."
      },
      pitfalls: [
        "Setting WALLET_ROOT dynamically fails with ORA-02095; it requires SCOPE=SPFILE in CDB$ROOT and a cluster/rolling restart.",
        "Pointing WALLET_ROOT to '.../wallet/tde' causes Oracle 19c to append a second '/tde' and fail with ORA-28353.",
        "Setting TDE_CONFIGURATION inside an individual PDB switches that PDB out of United Mode into Isolated Mode (using $WALLET_ROOT/<PDB_GUID>/tde)."
      ]
    },
    {
      id: "stage-2",
      stageNumber: 2,
      title: "Shared ASM / ACFS RAC Keystore (United Mode)",
      shortLabel: "2. United RAC Keystore",
      badge: "CONTAINER = ALL · SSO",
      summary: "Create the CDB software keystore (ewallet.p12) in CDB$ROOT, ensure all user PDBs are OPEN READ WRITE, activate distinct MEKs across CDB$ROOT and every PDB using CONTAINER = ALL, and create cluster-portable standard Auto-Login (cwallet.sso).",
      rationale: "In United Mode, one shared ewallet.p12 on ASM or ACFS stores unique MEKs for CDB$ROOT (CON_ID=1) and every PDB (CON_ID>=3). Omitting CONTAINER = ALL defaults to CONTAINER = CURRENT (keying only CDB$ROOT and leaving PDBs in OPEN_NO_MASTER_KEY). Leaving a PDB MOUNTED during SET KEY ... CONTAINER = ALL skips that PDB (ORA-46663 / OPEN_NO_MASTER_KEY).",
      activeNodes: ["pri-rac", "pri-storage"],
      activeLinks: ["link-pri-wallet"],
      flowTag: "Open All PDBs -> CREATE KEYSTORE (CDB$ROOT) -> SET KEYSTORE OPEN CONTAINER=ALL -> SET KEY CONTAINER=ALL -> Standard AUTO_LOGIN",
      commands: [
        {
          label: "1. Open All PDBs & Create Keystore in CDB$ROOT (ACFS or ASM)",
          lang: "sql",
          code: `-- Prerequisite on ACFS: mkdir -p /acfs_tde/FINCORE_P/wallet/tde && chmod 700 ...\n-- Prerequisite on ASM:  asmcmd mkdir +DATA/FINCORE_P/wallet && asmcmd mkdir +DATA/FINCORE_P/wallet/tde\n\nALTER SESSION SET CONTAINER = CDB$ROOT;\nALTER PLUGGABLE DATABASE ALL OPEN;\n\nADMINISTER KEY MANAGEMENT CREATE KEYSTORE IDENTIFIED BY "Str0ng_Swiss_TDE_Pwd#2026";\nADMINISTER KEY MANAGEMENT SET KEYSTORE OPEN IDENTIFIED BY "Str0ng_Swiss_TDE_Pwd#2026" CONTAINER = ALL;`
        },
        {
          label: "2. Generate Distinct MEKs Across CDB$ROOT & All Open PDBs",
          lang: "sql",
          code: `ALTER SESSION SET CONTAINER = CDB$ROOT;\nADMINISTER KEY MANAGEMENT SET KEY\n  IDENTIFIED BY "Str0ng_Swiss_TDE_Pwd#2026"\n  WITH BACKUP USING 'init_cdb_mek_2026'\n  CONTAINER = ALL;`
        },
        {
          label: "3. Create Standard (Cluster-Portable) Auto-Login Keystore",
          lang: "sql",
          code: `ALTER SESSION SET CONTAINER = CDB$ROOT;\n-- Strictly omit LOCAL keyword on shared RAC ASM/ACFS storage!\nADMINISTER KEY MANAGEMENT CREATE AUTO_LOGIN KEYSTORE\n  FROM KEYSTORE IDENTIFIED BY "Str0ng_Swiss_TDE_Pwd#2026";`
        },
        {
          label: "4. Sync Node 2 Into OPEN_AUTOLOGIN & Archive Off-Cluster Backup",
          lang: "bash",
          code: `srvctl stop instance -db FINCORE_P -instance FINCORE2\nsrvctl start instance -db FINCORE_P -instance FINCORE2\n\n# In SQL*Plus (CDB$ROOT), take explicit off-cluster wallet backup:\n# ALTER SESSION SET CONTAINER = CDB$ROOT;\n# ADMINISTER KEY MANAGEMENT BACKUP KEYSTORE USING 'cdb_baseline' FORCE KEYSTORE IDENTIFIED BY "Str0ng_Swiss_TDE_Pwd#2026" TO '/u01/app/oracle/admin/FINCORE_P/tde_backups';`
        }
      ],
      verification: {
        label: "Verify Cluster-Wide Keystore State Across All CON_IDs & RAC Nodes",
        sql: `SELECT inst_id, con_id, wrl_type, wrl_parameter, status, wallet_type, keystore_mode\nFROM gv$encryption_wallet\nORDER BY con_id, inst_id;\n\nSELECT con_id, key_id, tag, activation_time, backed_up\nFROM v$encryption_keys\nORDER BY con_id, activation_time DESC;`,
        expected: "Every INST_ID (1, 2) and open CON_ID (1, 3, 4, 5) reports STATUS = OPEN (or OPEN_AUTOLOGIN) and WALLET_TYPE = AUTOLOGIN; CON_ID = 1 shows KEYSTORE_MODE = NONE while PDBs show KEYSTORE_MODE = UNITED; V$ENCRYPTION_KEYS shows a unique active KEY_ID per CON_ID."
      },
      pitfalls: [
        "Omitting CONTAINER = ALL runs SET KEYSTORE OPEN / SET KEY with CONTAINER = CURRENT, silently leaving PDBs CLOSED or OPEN_NO_MASTER_KEY.",
        "Leaving any user PDB in MOUNTED state during SET KEY ... CONTAINER = ALL causes that PDB to be skipped (ORA-46663 or OPEN_NO_MASTER_KEY when opened later).",
        "Running CREATE LOCAL AUTO_LOGIN KEYSTORE on shared ASM/ACFS locks cwallet.sso to Node 1 and triggers ORA-28353 / ORA-28365 on Node 2."
      ]
    },
    {
      id: "stage-3",
      stageNumber: 3,
      title: "Multitenant Data Guard Sync & PDB Provisioning",
      shortLabel: "3. Data Guard CDB/PDB",
      badge: "MRP0 · Zero ORA-28374",
      summary: "Rotate MEKs across CDB$ROOT and all PDBs without halting Physical Standby MRP0, and synchronize TDE keys whenever new encrypted PDBs are created, cloned, or plugged on Primary.",
      rationale: "Both MEK rotations (SET KEY ... CONTAINER = ALL) and newly provisioned PDBs (CREATE PLUGGABLE DATABASE + SET KEY) write key-change KEY_ID markers to the CDB redo stream—never plaintext MEKs. On file-based Data Guard, Standby MRP0 crashes immediately with ORA-28374 if it reads a new PDB or rekey marker absent from Standby's ewallet.p12.",
      activeNodes: ["pri-rac", "pri-storage", "dg-redo", "sby-rac", "sby-storage"],
      activeLinks: ["link-pri-wallet", "link-dg-redo", "link-sby-wallet"],
      flowTag: "Pause MRP0 (APPLY-OFF) -> Ensure All RW PDBs Open -> SET KEY CONTAINER=ALL -> Sync ewallet.p12 & cwallet.sso -> Resume MRP0",
      commands: [
        {
          label: "1. Pause Standby Redo Apply & Confirm All Primary RW PDBs Open",
          lang: "bash",
          code: `dgmgrl /\nDGMGRL> EDIT DATABASE 'FINCORE_S' SET STATE='APPLY-OFF';\n\n# On Primary (FINCORE_P) SQL*Plus:\n# ALTER SESSION SET CONTAINER = CDB$ROOT;\n# ALTER PLUGGABLE DATABASE ALL OPEN;`
        },
        {
          label: "2. Rotate MEKs Across CDB$ROOT & All Open PDBs on Primary",
          lang: "sql",
          code: `ALTER SESSION SET CONTAINER = CDB$ROOT;\nADMINISTER KEY MANAGEMENT SET KEY\n  FORCE KEYSTORE\n  IDENTIFIED BY "Str0ng_Swiss_TDE_Pwd#2026"\n  WITH BACKUP USING 'rekey_cdb_2026_q4'\n  CONTAINER = ALL;`
        },
        {
          label: "3. Sync Updated ewallet.p12 & cwallet.sso to Standby WALLET_ROOT/tde",
          lang: "bash",
          code: `# Back up Standby wallet first, then copy BOTH files (or use MERGE KEYSTORE):\nscp /acfs_tde/FINCORE_P/wallet/tde/ewallet.p12 oracle@exa2dbadm01:/acfs_tde/FINCORE_S/wallet/tde/ewallet.p12\nscp /acfs_tde/FINCORE_P/wallet/tde/cwallet.sso oracle@exa2dbadm01:/acfs_tde/FINCORE_S/wallet/tde/cwallet.sso`
        },
        {
          label: "4. Reload Standby Wallet Cache (If Needed) & Resume Redo Apply",
          lang: "sql",
          code: `-- On Standby CDB$ROOT if V$ENCRYPTION_KEYS cache has not picked up new KEY_IDs:\nALTER SESSION SET CONTAINER = CDB$ROOT;\nADMINISTER KEY MANAGEMENT SET KEYSTORE CLOSE CONTAINER = ALL;\n-- (Or rolling Standby instance bounce if AUTOLOGIN prevents explicit close)\n-- Then in DGMGRL: EDIT DATABASE 'FINCORE_S' SET STATE='APPLY-ON';`
        }
      ],
      verification: {
        label: "Verify Standby Per-CON_ID Keystore State & MRP0 Apply",
        sql: `SELECT inst_id, con_id, wrl_type, status, wallet_type, keystore_mode\nFROM gv$encryption_wallet\nORDER BY con_id, inst_id;\n\nSELECT con_id, key_id, activation_time FROM v$encryption_keys ORDER BY con_id, activation_time DESC;\nSELECT process, status, thread#, sequence# FROM v$managed_standby WHERE process = 'MRP0';`,
        expected: "Standby GV$ENCRYPTION_WALLET reports OPEN across all INST_IDs and CON_IDs; V$ENCRYPTION_KEYS contains every Primary CON_ID's active KEY_ID; MRP0 shows APPLYING_LOG with zero ORA-28374."
      },
      pitfalls: [
        "Creating or cloning a new PDB on Primary (STANDBYS=ALL) and running SET KEY inside it while Standby MRP0 is active on file wallets triggers ORA-28374 on Standby.",
        "Leaving a Primary PDB MOUNTED during SET KEY ... CONTAINER = ALL creates MEK version skew across PDBs.",
        "Copying only ewallet.p12 without updating cwallet.sso leaves Standby auto-login serving stale keys."
      ]
    },
    {
      id: "stage-4",
      stageNumber: 4,
      title: "Multitenant OKV Integration & Migration (OKV|FILE -> OKV)",
      shortLabel: "4. CDB OKV Migration",
      badge: "OKV|FILE -> OKV",
      summary: "Enroll every Primary and Standby RAC node into one shared OKV Virtual Wallet (United Mode), deploy liborapkcs.so, upload CDB+PDB historical keys via okvutil, and cut over live via OKV|FILE -> SET KEY ... CONTAINER = ALL -> OKV.",
      rationale: "Centralizing a Multitenant CDB in an HA OKV cluster stores CDB$ROOT and all PDB MEKs inside one FINCORE_TDE_WALLET virtual wallet. Standby MRP0 automatically pulls newly rotated CDB keys or newly created PDB keys over KMIP/TLS (port 5696), eliminating Standby wallet file synchronization outages.",
      activeNodes: ["pri-rac", "sby-rac", "okv-cluster"],
      activeLinks: ["link-pri-okv", "link-sby-okv"],
      flowTag: "Enroll 4 RAC Endpoints -> root.sh (liborapkcs.so) -> okvutil upload -> OKV|FILE + SET KEY CONTAINER=ALL -> OKV",
      commands: [
        {
          label: "1. Install Node-Unique OKV Endpoint & Run root.sh on Every RAC Node",
          lang: "bash",
          code: `# On each node (Primary & Standby) under POSIX WALLET_ROOT/okv:\njava -jar okvclient.jar -d /u01/app/oracle/admin/FINCORE_P/wallet/okv -v\n\n# As root on every RAC node (installs /opt/oracle/extapi/64/hsm/oracle/1.0.0/liborapkcs.so):\n/u01/app/oracle/admin/FINCORE_P/wallet/okv/bin/root.sh`
        },
        {
          label: "2. Upload Existing CDB + PDB ewallet.p12 History to OKV Virtual Wallet",
          lang: "bash",
          code: `/u01/app/oracle/admin/FINCORE_P/wallet/okv/bin/okvutil upload \\\n  -l /u01/app/oracle/admin/FINCORE_P/wallet/tde \\\n  -t WALLET \\\n  -g FINCORE_TDE_WALLET -v 2`
        },
        {
          label: "3. Switch CDB$ROOT to OKV|FILE, Open & Migrate All Open PDBs Into OKV",
          lang: "sql",
          code: `ALTER SESSION SET CONTAINER = CDB$ROOT;\nALTER PLUGGABLE DATABASE ALL OPEN;\nALTER SYSTEM SET TDE_CONFIGURATION = 'KEYSTORE_CONFIGURATION=OKV|FILE' SCOPE = BOTH SID = '*';\n\nADMINISTER KEY MANAGEMENT SET KEYSTORE OPEN\n  FORCE KEYSTORE\n  IDENTIFIED BY "Okv_Endp0int_Pwd#2026"\n  CONTAINER = ALL;\n\nADMINISTER KEY MANAGEMENT SET KEY\n  FORCE KEYSTORE\n  IDENTIFIED BY "Okv_Endp0int_Pwd#2026"\n  WITH BACKUP USING 'pre_okv_cdb_cutover'\n  CONTAINER = ALL;`
        },
        {
          label: "4. Switch to Strict OKV (or Retain OKV|FILE With Node-Local tde_seps)",
          lang: "sql",
          code: `-- Option A: Strict Pure OKV (zero local secrets on DB hosts):\nALTER SESSION SET CONTAINER = CDB$ROOT;\nALTER SYSTEM SET TDE_CONFIGURATION = 'KEYSTORE_CONFIGURATION=OKV' SCOPE = BOTH SID = '*';\n\n-- Option B: Unattended RAC auto-open via node-local SEPS (keep OKV|FILE):\n-- Run per RAC node in CDB$ROOT after creating $WALLET_ROOT/tde_seps:\n-- ADMINISTER KEY MANAGEMENT ADD SECRET 'Okv_Endp0int_Pwd#2026' FOR CLIENT 'OKV_PASSWORD' TO LOCAL AUTO_LOGIN KEYSTORE '/u01/app/oracle/admin/FINCORE_P/wallet/tde_seps';\n-- ADMINISTER KEY MANAGEMENT SET KEYSTORE OPEN FORCE KEYSTORE IDENTIFIED BY EXTERNAL STORE CONTAINER = ALL;`
        }
      ],
      verification: {
        label: "Verify OKV Active State Across Every CON_ID & RAC Instance",
        sql: `SELECT inst_id, con_id, wrl_type, status, wallet_type, keystore_mode\nFROM gv$encryption_wallet\nORDER BY con_id, inst_id;\n\nSELECT con_id, key_id, origin, activation_time\nFROM v$encryption_keys\nORDER BY con_id, activation_time DESC;`,
        expected: "Every INST_ID and CON_ID shows WRL_TYPE = OKV (or HSM), STATUS = OPEN, KEYSTORE_MODE = UNITED (for PDBs); newest KEY_ID per CON_ID reflects OKV origin."
      },
      pitfalls: [
        "If WALLET_ROOT was on ASM (+DATA), you must move WALLET_ROOT to POSIX storage before OKV migration because okvclient.ora cannot reside inside ASM.",
        "Leaving a PDB MOUNTED during OKV|FILE cutover (SET KEY ... CONTAINER = ALL) leaves that PDB un-migrated (OPEN_NO_MASTER_KEY or stuck on old FILE key).",
        "Omitted Standby endpoint Read/Modify privileges on FINCORE_TDE_WALLET causes switchover rekeys to fail."
      ]
    },
    {
      id: "stage-5",
      stageNumber: 5,
      title: "PDB Online Encryption & Exadata Smart Scan Offload",
      shortLabel: "5. PDB Online & Smart Scan",
      badge: "AES256 · Cell Offload",
      summary: "Encrypt application tablespaces online inside target PDBs without downtime while preserving Exadata Smart Scan AES-NI hardware decryption offload, HCC compression ratios, and optimal RMAN/Data Pump efficiency.",
      rationale: "Tablespace encryption DDL executes strictly inside the target PDB container (ALTER SESSION SET CONTAINER = pdb_payments;). Exadata Storage Cells receive only the scoped tablespace key over RDS/RoCE (never the CDB or PDB MEK), decrypt blocks via Intel AES-NI, decompress HCC, and apply predicate pushdown in cell RAM.",
      activeNodes: ["pri-rac", "exadata-cells", "sby-rac"],
      activeLinks: ["link-pri-cells", "link-dg-redo"],
      flowTag: "SET CONTAINER=PDB -> ENCRYPTION ONLINE AES256 -> Cells Receive TS Key -> AES-NI Decrypt -> HCC Decompress -> Smart Scan Filter",
      commands: [
        {
          label: "1. Encrypt PDB Tablespace Online (ASM/OMF — Omit FILE_NAME_CONVERT)",
          lang: "sql",
          code: `-- Switch into target PDB first! Ensure +DATA free space >= largest datafile in PDB\nALTER SESSION SET CONTAINER = pdb_payments;\n\nALTER TABLESPACE CORE_TXN_DATA\n  ENCRYPTION ONLINE USING 'AES256'\n  ENCRYPT;`
        },
        {
          label: "2. Non-OMF PDB Tablespace Online Encryption (With FILE_NAME_CONVERT)",
          lang: "sql",
          code: `ALTER SESSION SET CONTAINER = pdb_wealth;\n\nALTER TABLESPACE WEALTH_LEDGER\n  ENCRYPTION ONLINE USING 'AES256'\n  ENCRYPT\n  FILE_NAME_CONVERT = ('/u02/oradata/FINCORE_P/pdb_wealth/ledger01.dbf', '/u02/oradata/FINCORE_P/pdb_wealth/ledger01_enc.dbf');`
        },
        {
          label: "3. Resume Interrupted PDB Online Encryption After Crash",
          lang: "sql",
          code: `ALTER SESSION SET CONTAINER = pdb_payments;\nALTER TABLESPACE CORE_TXN_DATA ENCRYPTION ONLINE FINISH ENCRYPT;`
        }
      ],
      verification: {
        label: "Verify Encrypted PDB Tablespaces & Smart Scan Offload",
        sql: `-- Run from CDB$ROOT to audit across all PDBs:\nSELECT c.con_id, c.name AS pdb_name, t.name AS ts_name,\n       e.encryptionalg, e.encryptedts, e.status\nFROM v$containers c\nJOIN v$tablespace t ON c.con_id = t.con_id\nJOIN v$encrypted_tablespaces e ON t.con_id = e.con_id AND t.ts# = e.ts#\nORDER BY c.con_id, t.name;\n\nSELECT inst_id, name, ROUND(value/1024/1024/1024, 2) AS gb\nFROM gv$sysstat\nWHERE name IN ('cell physical IO bytes eligible for predicate offload', 'cell physical IO interconnect bytes returned by smart scan')\nORDER BY name, inst_id;`,
        expected: "PDB_PAYMENTS.CORE_TXN_DATA shows ENCRYPTEDTS = YES, ENCRYPTIONALG = AES256, STATUS = NORMAL; Exadata Smart Scan offload bytes increase during full table scans."
      },
      pitfalls: [
        "Executing ALTER TABLESPACE CORE_TXN_DATA from CDB$ROOT fails with ORA-00959 (tablespace belongs to the PDB—always run ALTER SESSION SET CONTAINER = <pdb> first!).",
        "Supplying FILE_NAME_CONVERT on ASM/OMF fails with ORA-28437.",
        "Enabling RMAN CONFIGURE ENCRYPTION FOR DATABASE ON over encrypted PDB tablespaces burns compute CPU via redundant double encryption."
      ]
    }
  ],

  interviewQuestions: [
    // Category 1: Multitenant CDB/PDB Architecture (7 questions)
    {
      id: "IQ-01",
      category: "Multitenant CDB/PDB Architecture",
      difficulty: "Principal",
      timerSeconds: 180,
      question: "Contrast United Mode vs. Isolated Mode keystore architectures in Oracle 19c Multitenant on Exadata RAC + OKV. Which do you recommend as the Tier-1 Swiss banking standard and why?",
      executiveAnswer: {
        summary: "In United Mode, CDB$ROOT and all PDBs share one CDB-level keystore ($WALLET_ROOT/tde or one OKV Virtual Wallet), while each PDB still receives its own unique MEK (KEY_ID). In Isolated Mode, specific PDBs override TDE_CONFIGURATION locally to maintain separate keystores under $WALLET_ROOT/<PDB_GUID>/tde (or separate OKV wallets). Tier-1 Swiss banks standardize on United Mode + OKV for operational resilience and reserve Isolated Mode strictly for legally ring-fenced tenants.",
        keyPoints: [
          "View semantics: In GV$ENCRYPTION_WALLET, CDB$ROOT (CON_ID=1) reports KEYSTORE_MODE = NONE, whereas PDBs report UNITED or ISOLATED.",
          "United Mode benefits: Single WALLET_ROOT/tde or single OKV Virtual Wallet (FINCORE_TDE_WALLET) across RAC nodes, centralized CONTAINER = ALL rotations, simpler Data Guard sync, and zero per-PDB file sprawl.",
          "Isolated Mode trade-offs: Enables per-PDB wallet passwords and independent key custodians (CONTAINER = ALL from CDB$ROOT skips isolated PDBs), but multiplies wallet backups, OKV endpoint/wallet administration, and Data Guard sync complexity across dozens of PDBs."
        ],
        commandSnippet: `-- Inspect United vs Isolated status across every RAC node and container:\nSELECT inst_id, con_id, wrl_type, status, wallet_type, keystore_mode\nFROM gv$encryption_wallet\nORDER BY con_id, inst_id;`
      },
      redFlags: [
        "Claiming United Mode shares a single identical MEK across all PDBs (false—each PDB has its own distinct KEY_ID inside the shared keystore!).",
        "Thinking CDB$ROOT reports KEYSTORE_MODE = UNITED in GV$ENCRYPTION_WALLET (CON_ID = 1 reports NONE; PDBs report UNITED or ISOLATED)."
      ],
      followUp: {
        question: "How does a PDB enter Isolated Mode if WALLET_ROOT is already set at the CDB level?",
        answer: "By executing ALTER SESSION SET CONTAINER = <pdb_name>; followed by setting TDE_CONFIGURATION at the PDB level (ALTER SYSTEM SET TDE_CONFIGURATION = 'KEYSTORE_CONFIGURATION=FILE' SCOPE = BOTH;), or via ADMINISTER KEY MANAGEMENT FORCE ISOLATE KEYSTORE in 19.11+/19.14+. Oracle automatically resolves that PDB's keystore to $WALLET_ROOT/<PDB_GUID>/tde."
      }
    },
    {
      id: "IQ-02",
      category: "Multitenant CDB/PDB Architecture",
      difficulty: "Senior",
      timerSeconds: 150,
      question: "Explain the Oracle 19c TDE parameter hierarchy in Multitenant: how do WALLET_ROOT and TDE_CONFIGURATION behave across CDB$ROOT and PDBs, and why was sqlnet.ora ENCRYPTION_WALLET_LOCATION deprecated?",
      executiveAnswer: {
        summary: "WALLET_ROOT (static, set in CDB$ROOT SPFILE with SCOPE=SPFILE SID='*') defines the base root folder for all containers, while TDE_CONFIGURATION (dynamic, SCOPE=BOTH) sets the keystore mode (FILE, OKV, OKV|FILE, FILE|OKV). Moving away from per-node sqlnet.ora prevents RAC node drift and enables deterministic $WALLET_ROOT/tde, /okv, /tde_seps, and /<PDB_GUID>/tde layouts.",
        keyPoints: [
          "WALLET_ROOT cannot be changed at PDB level—it is CDB-level static and governs both United ($WALLET_ROOT/tde) and Isolated ($WALLET_ROOT/<PDB_GUID>/tde) path resolution.",
          "TDE_CONFIGURATION is dynamic and PDB-modifiable: inheriting it from CDB$ROOT keeps PDBs in United Mode; setting it inside a PDB places that PDB in Isolated Mode.",
          "Never leave legacy ENCRYPTION_WALLET_LOCATION in $ORACLE_HOME/network/admin/sqlnet.ora or $TNS_ADMIN/sqlnet.ora on any RAC node alongside WALLET_ROOT."
        ],
        commandSnippet: `ALTER SESSION SET CONTAINER = CDB$ROOT;\nALTER SYSTEM SET WALLET_ROOT = '/acfs_tde/FINCORE_P/wallet' SCOPE = SPFILE SID = '*';\n-- After RAC restart:\nALTER SYSTEM SET TDE_CONFIGURATION = 'KEYSTORE_CONFIGURATION=FILE' SCOPE = BOTH SID = '*';`
      },
      redFlags: [
        "Attempting to set WALLET_ROOT dynamically (ORA-02095) or trying to set a separate WALLET_ROOT path inside a PDB.",
        "Appending '/tde' to WALLET_ROOT—Oracle automatically appends '/tde', causing a double '/tde/tde' path and ORA-28353."
      ],
      followUp: {
        question: "What happens if an engineer accidentally sets TDE_CONFIGURATION inside PDB_PAYMENTS when the bank's standard is United Mode?",
        answer: "PDB_PAYMENTS switches to ISOLATED mode and stops reading CDB$ROOT's keystore, looking instead for $WALLET_ROOT/<PDB_GUID>/tde and risking ORA-28365 / ORA-28374 until isolated keys are united back or TDE_CONFIGURATION is reset at the PDB level."
      }
    },
    {
      id: "IQ-03",
      category: "Multitenant CDB/PDB Architecture",
      difficulty: "Principal",
      timerSeconds: 180,
      question: "Describe the CONTAINER = ALL vs. default CONTAINER = CURRENT trap during ADMINISTER KEY MANAGEMENT SET KEY, and explain exactly what happens if a PDB is in MOUNTED (closed) state during rotation.",
      executiveAnswer: {
        summary: "When connected to CDB$ROOT, ADMINISTER KEY MANAGEMENT defaults to CONTAINER = CURRENT—meaning omitting CONTAINER = ALL only rotates or opens CDB$ROOT (CON_ID=1) and leaves every PDB untouched. Conversely, running SET KEY ... CONTAINER = ALL skips any PDB currently in MOUNTED (closed) state (throwing ORA-46663 / leaving it un-keyed as OPEN_NO_MASTER_KEY or stuck on an expired MEK).",
        keyPoints: [
          "Always verify you are in CDB$ROOT (ALTER SESSION SET CONTAINER = CDB$ROOT;) and explicitly pass CONTAINER = ALL for CDB-wide OPEN, CLOSE, SET KEY, or REVERSE MIGRATE.",
          "Check V$PDBS before rotation: all user PDBs in United Mode MUST be OPEN READ WRITE (ALTER PLUGGABLE DATABASE ALL OPEN;). Any MOUNTED PDB cannot update its dictionary with the new MEK.",
          "Consequence of MOUNTED PDB: During initial provisioning or OKV reverse migration, the skipped PDB opens later with STATUS = OPEN_NO_MASTER_KEY (or throws ORA-46663 during REKEY); during routine rotation, it silently retains the stale MEK while other PDBs rotate!"
        ],
        commandSnippet: `-- Safe CDB-wide rotation sequence:\nALTER SESSION SET CONTAINER = CDB$ROOT;\nALTER PLUGGABLE DATABASE ALL OPEN;\nADMINISTER KEY MANAGEMENT SET KEY\n  FORCE KEYSTORE IDENTIFIED BY "Pwd#2026"\n  WITH BACKUP USING 'cdb_q4_rekey'\n  CONTAINER = ALL;`
      },
      redFlags: [
        "Running ADMINISTER KEY MANAGEMENT SET KEY in CDB$ROOT without CONTAINER = ALL and assuming all PDBs rotated.",
        "Rotating keys while a critical PDB is MOUNTED without either opening it first or keying/rotating it explicitly upon reopen."
      ],
      followUp: {
        question: "What happens to PDB$SEED (CON_ID = 2) when you run SET KEY ... CONTAINER = ALL while PDB$SEED is READ ONLY?",
        answer: "PDB$SEED normally remains READ ONLY and does not hold user encrypted tablespaces; Oracle skips updating read-only PDB$SEED unless PDB$SEED already contains encrypted objects (in which case ORA-46665 can occur if PDB$SEED needs rekeying while READ ONLY—requiring opening PDB$SEED temporarily READ WRITE RESTRICTED only if encrypted objects exist in seed, though best practice keeps PDB$SEED unencrypted and encrypts cloned PDBs upon creation/open)."
      }
    },
    {
      id: "IQ-04",
      category: "Multitenant CDB/PDB Architecture",
      difficulty: "Principal",
      timerSeconds: 150,
      question: "In a 120 TB Exadata CDB hosting 15 encrypted PDBs, why does ADMINISTER KEY MANAGEMENT SET KEY ... CONTAINER = ALL finish in roughly one second instead of re-encrypting 120 TB?",
      executiveAnswer: {
        summary: "Oracle TDE uses a two-tier envelope architecture per container. Each PDB maintains small internal Tablespace/Column Data Encryption Keys (DEKs) inside its datafile headers/dictionary encrypted by that PDB's MEK. SET KEY ... CONTAINER = ALL generates a new MEK per open container and only re-wraps those tiny DEKs—never touching the 120 TB of data blocks.",
        keyPoints: [
          "Tier 1 (MEKs): Stored externally in $WALLET_ROOT/tde/ewallet.p12 or OKV; mapped individually per CON_ID / PDB GUID.",
          "Tier 2 (DEKs): Stored inside each PDB's datafile headers/dictionary wrapped by that PDB's active MEK.",
          "Sub-second rotation: SET KEY writes new KEY_IDs to keystore/OKV, re-wraps each PDB's DEKs, and emits key-change redo markers without touching user data blocks."
        ],
        commandSnippet: `SELECT con_id, key_id, tag, creation_time, activation_time, origin\nFROM v$encryption_keys\nORDER BY con_id, activation_time DESC;`
      },
      redFlags: [
        "Confusing MEK rotation (SET KEY) with Tablespace DEK re-encryption (ALTER TABLESPACE ... ENCRYPTION ONLINE REKEY).",
        "Deleting old MEKs from ewallet.p12 or OKV after rotation (breaks historical RMAN/archived log decryption for those PDBs!)."
      ],
      followUp: {
        question: "If a single PDB (PDB_PAYMENTS) needs its actual tablespace blocks re-encrypted with a fresh AES256 DEK, how do you execute that without affecting PDB_WEALTH?",
        answer: "Run ALTER SESSION SET CONTAINER = pdb_payments; and execute ALTER TABLESPACE CORE_TXN_DATA ENCRYPTION ONLINE USING 'AES256' REKEY;—that re-encrypts only PDB_PAYMENTS's target tablespace datafiles online."
      }
    },
    {
      id: "IQ-05",
      category: "Multitenant CDB/PDB Architecture",
      difficulty: "Senior",
      timerSeconds: 120,
      question: "Compare Password-Protected (ewallet.p12), Standard Auto-Login (cwallet.sso), and Local Auto-Login keystores in a Multitenant Exadata RAC cluster.",
      executiveAnswer: {
        summary: "ewallet.p12 is password-protected and always required for CDB/PDB key maintenance (SET KEY, EXPORT, IMPORT, MERGE). Standard Auto-Login (cwallet.sso) allows unattended RAC node startup across shared ASM/ACFS, whereas Local Auto-Login binds cwallet.sso to a single host's fingerprint and breaks peer RAC nodes on shared storage.",
        keyPoints: [
          "Shared ASM/ACFS RAC in United Mode requires Standard Auto-Login (CREATE AUTO_LOGIN KEYSTORE FROM KEYSTORE ...)—never LOCAL.",
          "Local Auto-Login (CREATE LOCAL AUTO_LOGIN KEYSTORE) is reserved strictly for node-local SEPS ($WALLET_ROOT/tde_seps) holding OKV_PASSWORD on each RAC node or single-node standalone hosts.",
          "Even with cwallet.sso active, key rotations and PDB imports/exports require FORCE KEYSTORE IDENTIFIED BY \"<pwd>\" against ewallet.p12 (or OKV)."
        ],
        commandSnippet: `ALTER SESSION SET CONTAINER = CDB$ROOT;\n-- Omit LOCAL on shared ASM/ACFS RAC:\nADMINISTER KEY MANAGEMENT CREATE AUTO_LOGIN KEYSTORE\n  FROM KEYSTORE IDENTIFIED BY "Str0ng_Pwd#2026";`
      },
      redFlags: [
        "Using CREATE LOCAL AUTO_LOGIN KEYSTORE on shared ASM/ACFS in RAC.",
        "Deleting ewallet.p12 because cwallet.sso exists (cwallet.sso cannot rotate keys, export PDB keys, or recover backups!)."
      ],
      followUp: {
        question: "In United Mode with password-only ewallet.p12 (no cwallet.sso), what happens when a new PDB is opened after a CDB restart?",
        answer: "If you opened the keystore using SET KEYSTORE OPEN IDENTIFIED BY \"<pwd>\" CONTAINER = ALL before opening the PDBs, they open cleanly. If you forgot CONTAINER = ALL and opened only CDB$ROOT, opening a PDB with encrypted tablespaces fails with ORA-28365."
      }
    },
    {
      id: "IQ-06",
      category: "Multitenant CDB/PDB Architecture",
      difficulty: "Senior",
      timerSeconds: 120,
      question: "Explain the Multitenant backup retention discipline for TDE keystores across United and Isolated modes, and why RMAN never backs up keystores.",
      executiveAnswer: {
        summary: "RMAN deliberately excludes ewallet.p12 / cwallet.sso from database and PDB backups to maintain separation between ciphertext backups and encryption keys. In United Mode, backing up the CDB$ROOT keystore captures keys for all United PDBs; in Isolated Mode, each isolated PDB's keystore must be backed up separately.",
        keyPoints: [
          "Always use ADMINISTER KEY MANAGEMENT BACKUP KEYSTORE (or WITH BACKUP) rather than raw OS cp during active rotations to guarantee atomic snapshots.",
          "Retain historical wallet backups off-cluster for the full FINMA RMAN retention horizon (often 7–10 years) so historical PDB PITR or RMAN restores remain readable.",
          "In United Mode, verify BACKED_UP = YES across every CON_ID in V$ENCRYPTION_KEYS after SET KEY ... CONTAINER = ALL."
        ],
        commandSnippet: `ALTER SESSION SET CONTAINER = CDB$ROOT;\nADMINISTER KEY MANAGEMENT BACKUP KEYSTORE\n  USING 'pre_ru_202612'\n  FORCE KEYSTORE IDENTIFIED BY "Pwd#2026"\n  TO '/u01/app/oracle/admin/FINCORE_P/tde_backups';`
      },
      redFlags: [
        "Assuming RMAN BACKUP PLUGGABLE DATABASE or AUTOBACKUP includes ewallet.p12.",
        "Forgetting to back up Isolated PDB wallets ($WALLET_ROOT/<PDB_GUID>/tde) in backup schedules."
      ],
      followUp: {
        question: "If you drop a PDB (DROP PLUGGABLE DATABASE ... INCLUDING DATAFILES), should you delete its historical MEK from ewallet.p12 or OKV?",
        answer: "No! Never purge historical MEKs if RMAN backups, archived redo logs, or legal-hold tape snapshots of that PDB still exist within your retention policy—deleting the MEK renders those retained backups permanently unrecoverable."
      }
    },
    {
      id: "IQ-07",
      category: "Multitenant CDB/PDB Architecture",
      difficulty: "Senior",
      timerSeconds: 120,
      question: "How do ENCRYPT_NEW_TABLESPACES, AES256, and COMPATIBLE enforce encryption compliance across all PDBs in a Multitenant CDB?",
      executiveAnswer: {
        summary: "Setting ENCRYPT_NEW_TABLESPACES = ALWAYS in CDB$ROOT SPFILE (SCOPE=BOTH SID='*') ensures any permanent tablespace created in any PDB is automatically encrypted—defaulting to AES128 unless overridden or explicitly specified with ENCRYPTION USING 'AES256'. Tier-1 Swiss banks mandate explicit USING 'AES256' and COMPATIBLE >= 11.2.0.2 (19.0.0.0 in 19c).",
        keyPoints: [
          "If USING is omitted on CREATE TABLESPACE or ENCRYPTION ONLINE, Oracle defaults to AES128—audit V$ENCRYPTED_TABLESPACES across all CON_IDs to catch accidental AES128 tablespaces.",
          "With Intel AES-NI on Exadata compute nodes and storage cells, AES256 adds negligible latency (<1-2%) over AES128.",
          "Tablespace encryption preserves B-tree indexes, HCC compression, and Exadata Smart Scan across every PDB without schema rewrites."
        ],
        commandSnippet: `ALTER SESSION SET CONTAINER = CDB$ROOT;\nALTER SYSTEM SET ENCRYPT_NEW_TABLESPACES = ALWAYS SCOPE = BOTH SID = '*';\n-- Verify across all PDBs:\nSELECT con_id, ts#, encryptionalg, encryptedts, status FROM v$encrypted_tablespaces ORDER BY con_id;`
      },
      redFlags: [
        "Assuming ENCRYPT_NEW_TABLESPACES = ALWAYS automatically uses AES256 (if CREATE TABLESPACE omits ENCRYPTION USING 'AES256', Oracle defaults to AES128!).",
        "Using column-level TDE on Exadata PDBs instead of Tablespace TDE."
      ],
      followUp: {
        question: "Can a single PDB override ENCRYPT_NEW_TABLESPACES if an exception is temporarily approved?",
        answer: "Yes, ENCRYPT_NEW_TABLESPACES is PDB-modifiable (ALTER SESSION SET CONTAINER = <pdb>; ALTER SYSTEM SET ENCRYPT_NEW_TABLESPACES = DDL SCOPE = BOTH;), though Tier-1 banking guardrails forbid lowering it from ALWAYS in production."
      }
    },

    // Category 2: PDB Lifecycle (Plug, Clone & Relocate) (5 questions)
    {
      id: "IQ-08",
      category: "PDB Lifecycle (Plug, Clone & Relocate)",
      difficulty: "Principal",
      timerSeconds: 180,
      question: "Walk through unplugging a TDE-encrypted PDB from Source CDB and plugging it into Target CDB. How do file-based wallets (EXPORT/IMPORT ENCRYPTION KEYS) differ from plugging between two CDBs sharing the same OKV Virtual Wallet?",
      executiveAnswer: {
        summary: "With file-based keystores (or separate OKV wallets), you must switch into the source PDB and run EXPORT ENCRYPTION KEYS before unplugging, then switch into the plugged target PDB and run IMPORT ENCRYPTION KEYS before opening read-write unrestricted. If both Source and Target CDBs share the SAME OKV Virtual Wallet, Target CDB can access the PDB's existing KEY_ID directly from OKV without manual key export/import.",
        keyPoints: [
          "Source PDB step: ALTER SESSION SET CONTAINER = pdb_wealth; ADMINISTER KEY MANAGEMENT EXPORT ENCRYPTION KEYS WITH SECRET \"<sec>\" TO '<file.p12>' FORCE KEYSTORE IDENTIFIED BY \"<src_pwd>\"; (Never use WITH IDENTIFIER IN—all historical PDB keys must export together!).",
          "Unplug & Plug: Close PDB, UNPLUG INTO '<xml>', then CREATE PLUGGABLE DATABASE pdb_wealth USING '<xml>' on Target CDB (make sure Target CDB keystore is OPEN).",
          "Target PDB step: Initially ALTER PLUGGABLE DATABASE pdb_wealth OPEN puts it in RESTRICTED mode with PDB_PLUG_IN_VIOLATIONS ('Wallet Key Needed'). Run ALTER SESSION SET CONTAINER = pdb_wealth; ADMINISTER KEY MANAGEMENT IMPORT ENCRYPTION KEYS WITH SECRET \"<sec>\" FROM '<file.p12>' FORCE KEYSTORE IDENTIFIED BY \"<tgt_pwd>\" WITH BACKUP;, then CLOSE/OPEN PDB to clear RESTRICTED."
        ],
        commandSnippet: `-- Inside Source PDB:\nALTER SESSION SET CONTAINER = pdb_wealth;\nADMINISTER KEY MANAGEMENT EXPORT ENCRYPTION KEYS WITH SECRET "Exp_Sec#2026" TO '/tmp/pdb_wealth_keys.p12' FORCE KEYSTORE IDENTIFIED BY "Src_Pwd#2026";\n\n-- Inside Target PDB after plug:\nALTER SESSION SET CONTAINER = pdb_wealth;\nADMINISTER KEY MANAGEMENT IMPORT ENCRYPTION KEYS WITH SECRET "Exp_Sec#2026" FROM '/tmp/pdb_wealth_keys.p12' FORCE KEYSTORE IDENTIFIED BY "Tgt_Pwd#2026" WITH BACKUP;`
      },
      redFlags: [
        "Unplugging and dropping the source PDB before running EXPORT ENCRYPTION KEYS (leaves target PDB permanently locked unless source wallet backup still exists!).",
        "Trying to run EXPORT ENCRYPTION KEYS from CDB$ROOT instead of switching into ALTER SESSION SET CONTAINER = <pdb>."
      ],
      followUp: {
        question: "What happens if Source CDB and Target CDB use two DIFFERENT OKV virtual wallets (multi-tenant isolation), rather than one shared OKV virtual wallet?",
        answer: "If they do not share the same OKV virtual wallet, Target CDB cannot resolve the source PDB's KEY_ID inside OKV—so you MUST either run EXPORT/IMPORT ENCRYPTION KEYS (via file secret transfer) or link/migrate the PDB keys between virtual wallets in OKV before opening unrestricted."
      }
    },
    {
      id: "IQ-09",
      category: "PDB Lifecycle (Plug, Clone & Relocate)",
      difficulty: "Principal",
      timerSeconds: 180,
      question: "What happens when cloning a TDE-encrypted PDB or creating a Refreshable PDB over a DB link (CREATE PLUGGABLE DATABASE ... FROM ...@dblink)? Why is KEYSTORE IDENTIFIED BY required, and how do you avoid ORA-46697 and ORA-46659?",
      executiveAnswer: {
        summary: "When cloning or refreshing an encrypted PDB over a DB link, Oracle must transport encrypted key material and generate/activate a new MEK in the Target CDB's keystore—requiring the KEYSTORE IDENTIFIED BY \"<target_pwd>\" (or EXTERNAL STORE) clause. Omitting it throws ORA-46697; cloning a source PDB that lacks its own dedicated MEK (inherited/shared key) throws ORA-46659.",
        keyPoints: [
          "Ensure both Source CDB and Target CDB keystores are OPEN (with CDB$ROOT open on Target).",
          "Target syntax: CREATE PLUGGABLE DATABASE pdb_uat FROM pdb_payments@prod_link KEYSTORE IDENTIFIED BY \"<tgt_pwd>\"; (or KEYSTORE IDENTIFIED BY EXTERNAL STORE when using OKV/tde_seps).",
          "ORA-46659 ('master encryption keys for the given PDB not found'): Occurs if the source PDB was itself cloned earlier and never received its own local SET KEY. Fix by running SET KEY inside Source PDB first (ALTER SESSION SET CONTAINER = pdb_payments; ADMINISTER KEY MANAGEMENT SET KEY ...), or adding INCLUDING SHARED KEYS on clone."
        ],
        commandSnippet: `-- Remote clone or Refreshable PDB over DB link in Target CDB$ROOT:\nALTER SESSION SET CONTAINER = CDB$ROOT;\nCREATE PLUGGABLE DATABASE pdb_payments_rep\n  FROM pdb_payments@fincore_src_link\n  KEYSTORE IDENTIFIED BY "Target_Pwd#2026"\n  REFRESH MODE EVERY 15 MINUTES;`
      },
      redFlags: [
        "Omitting KEYSTORE IDENTIFIED BY when cloning an encrypted PDB over a DB link (hits ORA-46697: Keystore password required).",
        "Supplying the SOURCE CDB's wallet password instead of the TARGET CDB's wallet password in KEYSTORE IDENTIFIED BY."
      ],
      followUp: {
        question: "If a Refreshable PDB runs REFRESH MODE EVERY 15 MINUTES over a DB link against an encrypted source PDB, what happens if the source PDB rotates its MEK?",
        answer: "During refresh, redo from the source PDB applies into the refreshable clone; the target CDB keystore maintains its own cloned PDB key lineage, or if shared keys/refreshable transport requires source key material, ensure source and target keystores stay open (or re-sync/use INCLUDING SHARED KEYS if needed per 19c RU behavior)."
      }
    },
    {
      id: "IQ-10",
      category: "PDB Lifecycle (Plug, Clone & Relocate)",
      difficulty: "Principal",
      timerSeconds: 150,
      question: "How do you perform a near-zero-downtime PDB Relocation (RELOCATE AVAILABILITY MAX) of an encrypted PDB between two Exadata CDB clusters?",
      executiveAnswer: {
        summary: "PDB relocation over a DB link copies datafiles online, catches up incremental redo while source stays open, and automatically cuts over sessions on PDB OPEN—requiring KEYSTORE IDENTIFIED BY \"<tgt_pwd>\" (or EXTERNAL STORE) in Target CDB$ROOT and a dedicated MEK on the source PDB.",
        keyPoints: [
          "Pre-checks: Verify source PDB has its own active MEK (V$ENCRYPTION_KEYS for that CON_ID) and both CDB keystores are OPEN.",
          "Execute CREATE PLUGGABLE DATABASE pdb_wealth FROM pdb_wealth@src_cdb_link RELOCATE AVAILABILITY MAX KEYSTORE IDENTIFIED BY \"<tgt_pwd>\"; inside Target CDB$ROOT.",
          "Final cutover: Issue ALTER PLUGGABLE DATABASE pdb_wealth OPEN READ WRITE INSTANCES = ALL; on Target CDB (which drains/closes source and brings up target online across RAC nodes)."
        ],
        commandSnippet: `ALTER SESSION SET CONTAINER = CDB$ROOT;\nCREATE PLUGGABLE DATABASE pdb_wealth\n  FROM pdb_wealth@fincore_old_link\n  RELOCATE AVAILABILITY MAX\n  KEYSTORE IDENTIFIED BY "Target_Pwd#2026";\nALTER PLUGGABLE DATABASE pdb_wealth OPEN READ WRITE INSTANCES = ALL;`
      },
      redFlags: [
        "Running RELOCATE without KEYSTORE IDENTIFIED BY on an encrypted PDB (aborts with ORA-46697).",
        "Forgetting INSTANCES = ALL on a 2-node Exadata RAC target so PDB opens only on Node 1."
      ],
      followUp: {
        question: "After PDB relocation completes, how do you verify the relocated PDB has an active key and zero plug-in violations across all RAC nodes?",
        answer: "Query PDB_PLUG_IN_VIOLATIONS WHERE STATUS <> 'RESOLVED' and run SELECT inst_id, con_id, wrl_type, status, wallet_type, keystore_mode FROM gv$encryption_wallet ORDER BY con_id, inst_id; in Target CDB$ROOT."
      }
    },
    {
      id: "IQ-11",
      category: "PDB Lifecycle (Plug, Clone & Relocate)",
      difficulty: "Staff / Architect",
      timerSeconds: 180,
      question: "How do you consolidate an Isolated-mode PDB back into CDB United Mode (and vice versa), and what precautions are required if Data Guard Physical Standby is attached?",
      executiveAnswer: {
        summary: "In Oracle 19c (19.11+/19.14+), you can convert online inside the PDB using ADMINISTER KEY MANAGEMENT UNITE KEYSTORE (to pull an isolated PDB into United Mode) or FORCE ISOLATE KEYSTORE (to split a PDB out into $WALLET_ROOT/<PDB_GUID>/tde). On earlier 19c RUs, you export the PDB keys, reset PDB-level TDE_CONFIGURATION, and import keys into the root keystore. With Data Guard, always coordinate Standby wallet/OKV sync!",
        keyPoints: [
          "Isolated -> United (19.11+/19.14+): ALTER SESSION SET CONTAINER = pdb_wealth; ADMINISTER KEY MANAGEMENT UNITE KEYSTORE IDENTIFIED BY \"<iso_pwd>\" WITH ROOT KEYSTORE FORCE KEYSTORE IDENTIFIED BY \"<root_pwd>\" WITH BACKUP;",
          "United -> Isolated (19.11+/19.14+): ALTER SESSION SET CONTAINER = pdb_wealth; ADMINISTER KEY MANAGEMENT FORCE ISOLATE KEYSTORE IDENTIFIED BY \"<iso_pwd>\" FROM ROOT KEYSTORE FORCE KEYSTORE IDENTIFIED BY \"<root_pwd>\" WITH BACKUP;",
          "Earlier 19c RU fallback (Isolated -> United): EXPORT ENCRYPTION KEYS inside PDB -> ALTER SYSTEM RESET TDE_CONFIGURATION SCOPE=BOTH; inside PDB -> bounce PDB -> IMPORT ENCRYPTION KEYS into United keystore. On Data Guard file wallets, pause MRP0 and replicate updated root or <PDB_GUID> wallets to Standby!"
        ],
        commandSnippet: `-- Consolidate Isolated PDB back to United Mode (19.14+):\nALTER SESSION SET CONTAINER = pdb_wealth;\nADMINISTER KEY MANAGEMENT UNITE KEYSTORE\n  IDENTIFIED BY "Iso_Pwd#2026"\n  WITH ROOT KEYSTORE FORCE KEYSTORE IDENTIFIED BY "Root_Pwd#2026"\n  WITH BACKUP USING 'unite_pdb_wealth';`
      },
      redFlags: [
        "Deleting $WALLET_ROOT/<PDB_GUID>/tde/ewallet.p12 or running ALTER SYSTEM RESET TDE_CONFIGURATION in an isolated PDB WITHOUT first uniting or exporting/importing its keys into the root keystore (causes immediate ORA-28374!).",
        "Executing UNITE/ISOLATE on Primary while Standby lacks matching $WALLET_ROOT/<PDB_GUID>/tde or updated root wallet."
      ],
      followUp: {
        question: "After UNITE KEYSTORE succeeds, what does GV$ENCRYPTION_WALLET.KEYSTORE_MODE show for that PDB?",
        answer: "KEYSTORE_MODE transitions from ISOLATED to UNITED across all RAC instances, and its historical + active KEY_IDs now live inside CDB$ROOT's $WALLET_ROOT/tde keystore (or shared OKV wallet)."
      }
    },
    {
      id: "IQ-12",
      category: "PDB Lifecycle (Plug, Clone & Relocate)",
      difficulty: "Senior",
      timerSeconds: 150,
      question: "When adopting a legacy 19c Non-CDB database into a 19c Multitenant CDB as a new encrypted PDB, what TDE key steps must accompany noncdb_to_pdb.sql?",
      executiveAnswer: {
        summary: "Before unplugging the encrypted Non-CDB, open its wallet and run EXPORT ENCRYPTION KEYS to capture its entire historical MEK chain. After plugging the Non-CDB XML into the Target CDB, import the keys inside the new PDB container via IMPORT ENCRYPTION KEYS, bounce the PDB, and run @$ORACLE_HOME/rdbms/admin/noncdb_to_pdb.sql inside the PDB.",
        keyPoints: [
          "Non-CDB side (no container clause): ADMINISTER KEY MANAGEMENT EXPORT ENCRYPTION KEYS WITH SECRET \"<sec>\" TO '/tmp/legacy_noncdb.p12' FORCE KEYSTORE IDENTIFIED BY \"<noncdb_pwd>\"; then cleanly shut down, open read-only, and DBMS_PDB.DESCRIBE.",
          "Target CDB side: CREATE PLUGGABLE DATABASE pdb_legacy USING '/tmp/legacy.xml' COPY; -> open PDB (opens RESTRICTED) -> ALTER SESSION SET CONTAINER = pdb_legacy; -> IMPORT ENCRYPTION KEYS ... FORCE KEYSTORE ... WITH BACKUP;.",
          "Close & reopen PDB_LEGACY, execute @?/rdbms/admin/noncdb_to_pdb.sql, and optionally rotate to a fresh CDB-managed MEK."
        ],
        commandSnippet: `-- Inside Target PDB_LEGACY after CREATE PLUGGABLE DATABASE ... USING:\nALTER SESSION SET CONTAINER = pdb_legacy;\nADMINISTER KEY MANAGEMENT IMPORT ENCRYPTION KEYS\n  WITH SECRET "Mig_Sec#2026"\n  FROM '/tmp/legacy_noncdb.p12'\n  FORCE KEYSTORE IDENTIFIED BY "Cdb_Pwd#2026" WITH BACKUP;`
      },
      redFlags: [
        "Running noncdb_to_pdb.sql before importing the Non-CDB's TDE keys when dictionary/application tablespaces are encrypted.",
        "Leaving out historical keys during export (fails to read encrypted SYSTEM/user segments or old RMAN restores)."
      ],
      followUp: {
        question: "What if the legacy Non-CDB was ALREADY using the exact same OKV Virtual Wallet as the Target CDB?",
        answer: "If both share the identical OKV Virtual Wallet and OKV endpoint permissions, Target CDB can look up the Non-CDB's existing KEY_IDs directly inside OKV during plug-in, avoiding file export—though running a post-plug SET KEY inside the new PDB is still best practice for clean lineage."
      }
    },

    // Category 3: RAC & ASM/ACFS Governance (5 questions)
    {
      id: "IQ-13",
      category: "RAC & ASM/ACFS Governance",
      difficulty: "Principal",
      timerSeconds: 150,
      question: "Compare placing CDB WALLET_ROOT on ASM (+DATA) versus ACFS (/acfs_tde) in a 2-node Exadata RAC CDB, especially ahead of a planned OKV migration.",
      executiveAnswer: {
        summary: "Both ASM and ACFS provide cluster-wide shared wallet visibility for United Mode across RAC nodes. However, ASM is non-POSIX and cannot host OKV configs ($WALLET_ROOT/okv/conf/okvclient.ora) or Isolated PDB directories easily with CLI tools, whereas ACFS (or POSIX OS paths for OKV) seamlessly accommodates /tde, /okv, and /<PDB_GUID>/tde.",
        keyPoints: [
          "ASM (+DATA/FINCORE_P/wallet/tde): Native Grid Infrastructure redundancy without ADVM/ACFS mount management, but requires asmcmd mkdir/cp and forces a static WALLET_ROOT migration to POSIX when adopting OKV.",
          "ACFS (/acfs_tde/FINCORE_P/wallet): Cluster-wide POSIX mount supporting native OS cp/scp, automated backup scripts, and clean /<PDB_GUID>/tde directory creation for any Isolated PDBs.",
          "When migrating to OKV, each RAC node needs its own unique okvclient.jar endpoint certificate—deploy node-local $WALLET_ROOT/okv and $WALLET_ROOT/tde_seps under an identical POSIX WALLET_ROOT path across every compute node."
        ],
        commandSnippet: `asmcmd ls -l +DATA/FINCORE_P/wallet/tde/\nsrvctl status filesystem -volume vol_tde -diskgroup DATA`
      },
      redFlags: [
        "Attempting to install okvclient.jar directly inside ASM (+DATA).",
        "Forgetting to pre-create +DATA/FINCORE_P/wallet and +DATA/FINCORE_P/wallet/tde via asmcmd mkdir before CREATE KEYSTORE."
      ],
      followUp: {
        question: "If you isolate one PDB on an ASM-backed CDB, where does Oracle attempt to create its isolated wallet?",
        answer: "Oracle resolves $WALLET_ROOT/<PDB_GUID>/tde—so on ASM (+DATA/FINCORE_P/wallet), you must pre-create +DATA/FINCORE_P/wallet/<PDB_GUID>/tde in asmcmd before running CREATE KEYSTORE inside that isolated PDB."
      }
    },
    {
      id: "IQ-14",
      category: "RAC & ASM/ACFS Governance",
      difficulty: "Senior",
      timerSeconds: 150,
      question: "After maintenance, FINCORE1 opens CDB$ROOT and all PDBs cleanly, while FINCORE2 throws ORA-28365 / ORA-28353 across every CON_ID. Walk through your diagnostic query and root-cause checklist.",
      executiveAnswer: {
        summary: "Query GV$ENCRYPTION_WALLET ordered by CON_ID, INST_ID to isolate node drift immediately. On a shared ASM/ACFS United keystore, INST_ID=1 OPEN and INST_ID=2 CLOSED across all CON_IDs usually indicates either CREATE LOCAL AUTO_LOGIN KEYSTORE was used on Node 1, WALLET_ROOT differs for SID=FINCORE2, or ACFS/sqlnet.ora drifted on Node 2.",
        keyPoints: [
          "Always query GV$ENCRYPTION_WALLET (including INST_ID, CON_ID, STATUS, WALLET_TYPE, KEYSTORE_MODE ORDER BY CON_ID, INST_ID)—never single-instance V$ENCRYPTION_WALLET.",
          "Check GV$PARAMETER per INST_ID for wallet_root and tde_configuration, plus check for stray sqlnet.ora entries on Node 2.",
          "Test cwallet.sso portability: if Node 1 auto-opens while Node 2 fails ORA-28353 on the exact same shared file, cwallet.sso was created with LOCAL—remove and recreate without LOCAL."
        ],
        commandSnippet: `SELECT inst_id, con_id, wrl_parameter, status, wallet_type, keystore_mode\nFROM gv$encryption_wallet\nORDER BY con_id, inst_id;`
      },
      redFlags: [
        "Querying V$ENCRYPTION_WALLET from Node 1 and declaring the cluster healthy.",
        "Running CREATE KEYSTORE on Node 2 to 'fix' it—creating a divergent keystore that breaks all encrypted tablespaces!"
      ],
      followUp: {
        question: "What if ONLY CON_ID = 4 (PDB_WEALTH) shows CLOSED on Node 2 while CON_ID = 1, 3, 5 are OPEN on both nodes?",
        answer: "Check KEYSTORE_MODE for CON_ID = 4! If PDB_WEALTH is in ISOLATED mode, Node 2 may have a missing/local-bound $WALLET_ROOT/<PDB_GUID>/tde/cwallet.sso, or PDB_WEALTH was just opened without a manual SET KEYSTORE OPEN inside PDB_WEALTH on Node 2."
      }
    },
    {
      id: "IQ-15",
      category: "RAC & ASM/ACFS Governance",
      difficulty: "Senior",
      timerSeconds: 120,
      question: "Describe the zero-downtime rolling procedure to migrate an active 2-node Multitenant Exadata RAC CDB from legacy sqlnet.ora ENCRYPTION_WALLET_LOCATION to 19c WALLET_ROOT.",
      executiveAnswer: {
        summary: "Stage the existing ewallet.p12 and standard cwallet.sso inside the new $WALLET_ROOT/tde directory first, configure static WALLET_ROOT and TDE_CONFIGURATION in CDB$ROOT SPFILE (SID='*'), remove legacy sqlnet.ora entries per node as each instance bounces rolling via srvctl, and verify GV$ENCRYPTION_WALLET across all CON_IDs and INST_IDs.",
        keyPoints: [
          "Ensure standard (non-LOCAL) cwallet.sso exists in $WALLET_ROOT/tde before restarting nodes so every PDB auto-opens on restart.",
          "Freeze all SET KEY rotations and PDB plug/clone changes during the brief rolling window while Node 1 and Node 2 run across the parameter transition.",
          "Bounce FINCORE2 via srvctl stop/start instance, verify all CON_IDs show OPEN on INST_ID=2, then bounce FINCORE1."
        ],
        commandSnippet: `ALTER SESSION SET CONTAINER = CDB$ROOT;\nALTER SYSTEM SET WALLET_ROOT = '/acfs_tde/FINCORE_P/wallet' SCOPE = SPFILE SID = '*';\nALTER SYSTEM SET TDE_CONFIGURATION = 'KEYSTORE_CONFIGURATION=FILE' SCOPE = SPFILE SID = '*';\n-- Rolling bounce via srvctl stop/start instance`
      },
      redFlags: [
        "Running srvctl stop database (full CDB outage across all PDBs) instead of rolling instance restarts.",
        "Deleting the legacy sqlnet.ora wallet files before both RAC instances have completed the rolling bounce."
      ],
      followUp: {
        question: "If a PDB is running in Isolated Mode during this WALLET_ROOT migration, what extra staging step is needed before the rolling restart?",
        answer: "Every isolated PDB's ewallet.p12 and cwallet.sso must be staged under $WALLET_ROOT/<PDB_GUID>/tde/ BEFORE the rolling bounce, because once WALLET_ROOT is active Oracle resolves isolated PDB wallets strictly relative to $WALLET_ROOT/<PDB_GUID>/tde/."
      }
    },
    {
      id: "IQ-16",
      category: "RAC & ASM/ACFS Governance",
      difficulty: "Principal",
      timerSeconds: 150,
      question: "If Swiss security policy forbids file-based cwallet.sso (Auto-Login), what happens across CDB$ROOT and PDBs during an unattended CRS node eviction and auto-restart?",
      executiveAnswer: {
        summary: "Clusterware restarts the instance and opens CDB$ROOT/PDBs only until encrypted blocks are hit—because without cwallet.sso or OKV tde_seps, the keystore remains STATUS=CLOSED across all CON_IDs in that instance's SGA. Queries and crash recovery touching encrypted PDB tablespaces fail with ORA-28365 until SYSKM runs SET KEYSTORE OPEN ... CONTAINER = ALL on that node.",
        keyPoints: [
          "Password-protected keystores open in SGA memory per RAC instance—opening Node 1 does NOT open Node 2.",
          "If a PDB has encrypted tablespaces and uses SAVE STATE across restarts, opening that PDB on a restarted instance with STATUS=CLOSED triggers ORA-28365 during open/recovery.",
          "This operational fragility is why Tier-1 banks pair OKV (network TLS authentication + instant endpoint kill-switch) with tde_seps rather than manual password-only wallets."
        ],
        commandSnippet: `-- Must execute on restarted RAC instance in CDB$ROOT:\nALTER SESSION SET CONTAINER = CDB$ROOT;\nADMINISTER KEY MANAGEMENT SET KEYSTORE OPEN\n  IDENTIFIED BY "Str0ng_Swiss_TDE_Pwd#2026"\n  CONTAINER = ALL;`
      },
      redFlags: [
        "Believing CRS automatically caches the wallet password or propagates Node 1's open keystore state into Node 2's SGA.",
        "Forgetting CONTAINER = ALL when manually unlocking a restarted RAC node—leaving PDBs CLOSED."
      ],
      followUp: {
        question: "If you open the keystore manually on Node 2, should you run ALTER PLUGGABLE DATABASE ALL OPEN afterwards?",
        answer: "Yes—if any PDB failed to open automatically during instance startup due to ORA-28365 (remaining in MOUNTED), run ALTER PLUGGABLE DATABASE ALL OPEN INSTANCES = ('FINCORE2') (or open the affected PDBs on the restarted node) right after opening the keystore."
      }
    },
    {
      id: "IQ-17",
      category: "RAC & ASM/ACFS Governance",
      difficulty: "Senior",
      timerSeconds: 120,
      question: "How do you implement least-privilege separation of duties for TDE administration across CDB$ROOT and PDBs in a Tier-1 Swiss bank?",
      executiveAnswer: {
        summary: "Grant SYSKM to dedicated key-custodian accounts—either as a CDB common user (C##TDE_CUSTODIAN CONTAINER=ALL) for United Mode administration or a PDB-local SYSKM user for Isolated Mode tenants. Combine with Unified Auditing of ADMINISTER KEY MANAGEMENT shipped off-box to SIEM.",
        keyPoints: [
          "SYSKM grants keystore lifecycle privileges (CREATE, OPEN, CLOSE, SET KEY, BACKUP, EXPORT/IMPORT) WITHOUT granting SYSDBA or SELECT ANY TABLE data access.",
          "Common user (C##TDE_CUSTODIAN) requires CONTAINER = ALL when granted in CDB$ROOT so it can operate across United Mode containers.",
          "Enforce chmod 700 on OS backup directories, hardware RBAC inside OKV virtual wallets, and Unified Audit policies on TDE components."
        ],
        commandSnippet: `ALTER SESSION SET CONTAINER = CDB$ROOT;\nCREATE USER c##tde_custodian IDENTIFIED BY "Vault_Pwd#2026" CONTAINER = ALL;\nGRANT SYSKM TO c##tde_custodian CONTAINER = ALL;`
      },
      redFlags: [
        "Creating a common C## user without CONTAINER = ALL (fails with ORA-65094 / ORA-65049).",
        "Using SYS / SYSDBA for all key custodian operations while claiming separation of duties."
      ],
      followUp: {
        question: "Can a PDB-local DBA with PDB_DBA role open or rotate keys in United Mode?",
        answer: "No—unless explicitly granted SYSKM locally, a standard PDB_DBA cannot execute ADMINISTER KEY MANAGEMENT; and in United Mode, CDB-wide keystore management stays strictly with CDB SYSKM custodians."
      }
    },

    // Category 4: Data Guard Sync & Rekey (6 questions)
    {
      id: "IQ-18",
      category: "Data Guard Sync & Rekey",
      difficulty: "Principal",
      timerSeconds: 150,
      question: "What exactly is written to the redo stream when SET KEY ... CONTAINER = ALL runs on a Multitenant Primary, and why does Standby MRP0 halt with ORA-28374 on file-based keystores?",
      executiveAnswer: {
        summary: "SET KEY writes only cryptographic key-change metadata markers (the new KEY_ID per CON_ID) into the redo stream—NEVER plaintext or wrapped MEKs. When Standby MRP0 processes that marker in a file-based Data Guard setup, it looks up that CON_ID's KEY_ID in Standby's wallet and immediately aborts with ORA-28374 if missing.",
        keyPoints: [
          "Separation of duties: Redo logs travel across networks and archive backups; keeping MEKs out of redo ensures archived logs alone cannot decrypt banking data.",
          "In a CDB, SET KEY ... CONTAINER = ALL generates multiple KEY_ID change markers (one for CDB$ROOT and one per open RW PDB) in rapid succession.",
          "Because Data Guard log shipping + MRP0 apply occur in milliseconds, rotating keys on Primary with APPLY-ON active triggers an instant ORA-28374 race failure on Standby."
        ],
        commandSnippet: `-- Always pause Standby apply before Primary file-wallet rekey:\ndgmgrl / "EDIT DATABASE 'FINCORE_S' SET STATE='APPLY-OFF';"`
      },
      redFlags: [
        "Claiming Data Guard redo transport automatically carries TDE keys to Standby.",
        "Assuming Standby only needs the new wallet at switchover time."
      ],
      followUp: {
        question: "Does pausing APPLY-OFF on Standby increase RPO (data loss exposure) during a Primary crash?",
        answer: "No! EDIT DATABASE ... SET STATE='APPLY-OFF' pauses only the MRP0 apply process. RFS continues writing redo synchronously/asynchronously into Standby Redo Logs (SRLs), keeping RPO=0 protection intact while you copy the updated wallet."
      }
    },
    {
      id: "IQ-19",
      category: "Data Guard Sync & Rekey",
      difficulty: "Principal",
      timerSeconds: 180,
      question: "Give the exact zero-incident SOP for rotating MEKs across CDB$ROOT and all PDBs on a file-based Exadata Data Guard pair.",
      executiveAnswer: {
        summary: "Pause Standby MRP0 (APPLY-OFF), verify all Primary RW PDBs are OPEN, run SET KEY FORCE KEYSTORE ... WITH BACKUP CONTAINER = ALL from Primary CDB$ROOT, back up Standby's wallet, copy both updated ewallet.p12 and cwallet.sso to Standby, reload Standby wallet so all CON_IDs show the new KEY_IDs, and resume APPLY-ON.",
        keyPoints: [
          "Step 1: Verify DGMGRL health and set FINCORE_S to APPLY-OFF (RFS continues protecting RPO).",
          "Step 2: On Primary CDB$ROOT, ensure all user PDBs are OPEN READ WRITE (ALTER PLUGGABLE DATABASE ALL OPEN;), then run ADMINISTER KEY MANAGEMENT SET KEY FORCE KEYSTORE IDENTIFIED BY \"<pwd>\" WITH BACKUP USING '<tag>' CONTAINER = ALL;.",
          "Step 3: Back up Standby's existing wallet, copy Primary's updated ewallet.p12 and cwallet.sso to Standby $WALLET_ROOT/tde (scp for ACFS or asmcmd cp for ASM).",
          "Step 4: Close/reopen Standby keystore with CONTAINER = ALL (or rolling Standby bounce if AUTOLOGIN caches old handles), verify Standby V$ENCRYPTION_KEYS matches Primary across every CON_ID, then set APPLY-ON."
        ],
        commandSnippet: `-- Primary CDB$ROOT after APPLY-OFF:\nALTER SESSION SET CONTAINER = CDB$ROOT;\nALTER PLUGGABLE DATABASE ALL OPEN;\nADMINISTER KEY MANAGEMENT SET KEY FORCE KEYSTORE IDENTIFIED BY "Pwd#2026" WITH BACKUP USING 'cdb_rekey_q4' CONTAINER = ALL;`
      },
      redFlags: [
        "Forgetting CONTAINER = ALL on Primary SET KEY (rotates only CON_ID=1 while leaving PDBs on old keys).",
        "Resuming APPLY-ON before verifying Standby V$ENCRYPTION_KEYS contains every newly rotated CON_ID KEY_ID."
      ],
      followUp: {
        question: "If Standby is open in Active Data Guard (READ ONLY WITH APPLY), can you run SET KEYSTORE CLOSE/OPEN without restarting Standby instances?",
        answer: "If Standby uses password-only ewallet.p12, yes—SET KEYSTORE CLOSE/OPEN CONTAINER = ALL refreshes memory. If Standby uses cwallet.sso (AUTOLOGIN), Oracle may block explicit CLOSE while auto-login is active or cache handles, in which case a rolling bounce of Standby instances via srvctl cleanly reloads the new cwallet.sso/ewallet.p12 before APPLY-ON."
      }
    },
    {
      id: "IQ-20",
      category: "Data Guard Sync & Rekey",
      difficulty: "Staff / Architect",
      timerSeconds: 180,
      question: "What happens to Physical Standby MRP0 when you create, clone, or plug a new encrypted PDB on Primary? Contrast file-based wallets vs. OKV, and STANDBYS=ALL vs. STANDBYS=NONE.",
      executiveAnswer: {
        summary: "When creating/cloning a PDB with STANDBYS=ALL (default), Primary ships PDB creation and MEK activation redo immediately. With file-based wallets, Standby MRP0 crashes with ORA-28374 unless you paused MRP0 or created with STANDBYS=NONE, synced the updated Primary keystore to Standby, and restored/enabled the PDB. With shared OKV, Standby fetches the new PDB's KEY_ID automatically over port 5696!",
        keyPoints: [
          "File-based wallet + STANDBYS=ALL: Pause MRP0 (APPLY-OFF) BEFORE running CREATE PLUGGABLE DATABASE ... KEYSTORE IDENTIFIED BY or SET KEY inside the new PDB, copy updated ewallet.p12 + cwallet.sso to Standby, verify Standby sees the new KEY_ID, then resume APPLY-ON.",
          "File-based wallet + STANDBYS=NONE (for remote/unplugged PDBs whose files didn't replicate via seed): Create PDB with STANDBYS=NONE on Primary, sync wallet to Standby, restore PDB datafiles to Standby via RMAN (RESTORE PLUGGABLE DATABASE ... FROM SERVICE), then enable recovery for that PDB.",
          "OKV advantage: Both Primary and Standby read FINCORE_TDE_WALLET in OKV; new PDB MEKs written by Primary are instantly readable by Standby MRP0 with zero file copies!"
        ],
        commandSnippet: `-- Safe file-based flow for remote clone into DG Primary:\n-- 1) Pause Standby apply (APPLY-OFF) or use STANDBYS=NONE\n-- 2) Run CREATE PLUGGABLE DATABASE pdb_new FROM src@link KEYSTORE IDENTIFIED BY "Pwd#2026" STANDBYS=NONE;\n-- 3) Sync updated ewallet.p12 + cwallet.sso to Standby -> RMAN restore PDB -> enable PDB recovery`
      },
      redFlags: [
        "Executing a remote DB-link clone (CREATE PLUGGABLE DATABASE ... FROM ...@dblink) on Primary with STANDBYS=ALL and expecting Standby to pull remote DB-link datafiles automatically over Data Guard redo (remote clone datafiles are NOT in Primary redo—Standby will fail with missing files/ORA-01274 unless STANDBYS=NONE + RMAN FROM SERVICE or standby_pdb_source_file_dblink is configured!).",
        "Forgetting that even with STANDBYS=ALL (from PDB$SEED), keying the new PDB writes a new KEY_ID redo marker that breaks file-based Standby MRP0 with ORA-28374."
      ],
      followUp: {
        question: "Wait—what IS standby_pdb_source_file_dblink in 19c, and how does it interact with TDE?",
        answer: "In 19c, configuring STANDBY_PDB_SOURCE_FILE_DBLINK on Standby lets Standby pull files over a DB link automatically during remote PDB cloning with STANDBYS=ALL—HOWEVER, Standby STILL requires the TDE key (either via shared OKV virtual wallet or pre-synced file wallet) before MRP0 applies encrypted redo for that PDB!"
      }
    },
    {
      id: "IQ-21",
      category: "Data Guard Sync & Rekey",
      difficulty: "Senior",
      timerSeconds: 120,
      question: "In Active Data Guard (CDB + PDBs open READ ONLY WITH APPLY), how does TDE behave for PDB reporting queries vs. MRP0 background recovery?",
      executiveAnswer: {
        summary: "Both MRP0 redo apply and ADG read-only SQL sessions across every open PDB rely on Standby's active keystore being OPEN across all Standby RAC nodes and all CON_IDs.",
        keyPoints: [
          "Query GV$ENCRYPTION_WALLET ORDER BY CON_ID, INST_ID on Standby: every Standby RAC node and every open PDB must show STATUS = OPEN.",
          "If Standby has 2 RAC nodes and reporting services load-balance across FINCORS1 and FINCORS2, a closed wallet on FINCORS2 breaks reporting queries on that node with ORA-28365 even if MRP0 runs on FINCORS1.",
          "With manual password wallets (no cwallet.sso), open the keystore in MOUNT with CONTAINER = ALL on every Standby instance before ALTER DATABASE OPEN READ ONLY."
        ],
        commandSnippet: `SELECT inst_id, con_id, wrl_type, status, wallet_type, keystore_mode\nFROM gv$encryption_wallet\nORDER BY con_id, inst_id;`
      },
      redFlags: [
        "Assuming a MOUNTED Standby does not need the TDE keystore open for MRP0.",
        "Validating only INST_ID=1 or only CON_ID=1 on an Active Data Guard RAC Standby."
      ],
      followUp: {
        question: "In Active Data Guard, if one PDB on Standby is intentionally kept closed (MOUNTED), does MRP0 still apply redo to its datafiles?",
        answer: "Yes—MRP0 applies physical redo blocks at the CDB instance level as long as CDB$ROOT's keystore contains all PDB KEY_IDs in United Mode (and is OPEN). However, if that PDB is in Isolated Mode with its own separate keystore, its isolated keystore must also be accessible/open for recovery."
      }
    },
    {
      id: "IQ-22",
      category: "Data Guard Sync & Rekey",
      difficulty: "Principal",
      timerSeconds: 150,
      question: "After a DBA rotated keys on Primary without pausing Standby, MRP0 halted with ORA-28374. How do you safely combine keys into Standby's wallet using MERGE KEYSTORE instead of risky file overwrites?",
      executiveAnswer: {
        summary: "Never overwrite Standby's ewallet.p12 blindly—back up Standby's current wallet first, stage Primary's updated wallet in a temporary folder on Standby, run ADMINISTER KEY MANAGEMENT MERGE KEYSTORE from Standby CDB$ROOT, refresh cwallet.sso, reload Standby instances, and resume APPLY-ON.",
        keyPoints: [
          "MERGE KEYSTORE merges all missing KEY_IDs across CDB$ROOT and all PDBs non-destructively without losing any Standby-only keys.",
          "Confirm DGMGRL shows APPLY-OFF before merging.",
          "Refresh cwallet.sso (CREATE AUTO_LOGIN KEYSTORE omitting LOCAL), verify V$ENCRYPTION_KEYS on Standby shows the missing CON_ID KEY_IDs across RAC instances (bounce rolling if cached), and re-enable APPLY-ON."
        ],
        commandSnippet: `-- On Standby CDB$ROOT:\nALTER SESSION SET CONTAINER = CDB$ROOT;\nADMINISTER KEY MANAGEMENT MERGE KEYSTORE '/tmp/pri_tde_stage'\n  IDENTIFIED BY "Pri_Pwd#2026"\n  INTO EXISTING KEYSTORE '/acfs_tde/FINCORE_S/wallet/tde'\n  IDENTIFIED BY "Sby_Pwd#2026"\n  WITH BACKUP USING 'merge_cdb_28374';`
      },
      redFlags: [
        "Overwriting Standby's ewallet.p12 without taking a backup first.",
        "Forgetting to update cwallet.sso or bounce Standby RAC nodes if SGA auto-login cache still holds the pre-merge wallet."
      ],
      followUp: {
        question: "How do you identify the exact CON_ID and KEY_ID causing ORA-28374 on Standby?",
        answer: "Inspect the Standby trace file named in the alert log alongside SELECT con_id, key_id, creation_time FROM v$encryption_keys ORDER BY con_id, creation_time DESC; on Primary vs. Standby—the missing KEY_ID and CON_ID stand out immediately."
      }
    },
    {
      id: "IQ-23",
      category: "Data Guard Sync & Rekey",
      difficulty: "Principal",
      timerSeconds: 150,
      question: "What Multitenant TDE checks must pass before executing a planned Data Guard Switchover in a UBS change window?",
      executiveAnswer: {
        summary: "Verify 100% per-CON_ID key parity between Primary and Standby V$ENCRYPTION_KEYS, confirm GV$ENCRYPTION_WALLET shows OPEN across every INST_ID and CON_ID on Standby, verify Read/Modify OKV permissions for all Standby RAC endpoints, and validate SPFILE parameter parity.",
        keyPoints: [
          "Key parity: Zero missing KEY_IDs across CDB$ROOT and every PDB (including historical keys for RMAN restores).",
          "Cluster parity: GV$ENCRYPTION_WALLET ordered by CON_ID, INST_ID shows zero CLOSED or OPEN_NO_MASTER_KEY containers on any Standby RAC node.",
          "OKV & SPFILE parity: Standby RAC endpoints hold Read/Modify (not Read-Only!) on FINCORE_TDE_WALLET, and Standby SPFILE matches WALLET_ROOT, TDE_CONFIGURATION, ENCRYPT_NEW_TABLESPACES=ALWAYS, and STANDBY_FILE_MANAGEMENT=AUTO."
        ],
        commandSnippet: `-- Pre-switchover audit on both FINCORE_P and FINCORE_S:\nSELECT inst_id, con_id, wrl_type, status, wallet_type, keystore_mode\nFROM gv$encryption_wallet ORDER BY con_id, inst_id;\nSELECT con_id, key_id, origin, activation_time FROM v$encryption_keys ORDER BY con_id, activation_time DESC;`
      },
      redFlags: [
        "Assuming DGMGRL VALIDATE DATABASE tests OKV Write/Modify permissions on Standby endpoints before switchover.",
        "Checking only CON_ID = 1 on Standby instead of every PDB's CON_ID."
      ],
      followUp: {
        question: "What breaks right after switchover if Standby endpoints only had Read-Only permissions on the OKV Virtual Wallet?",
        answer: "The newly promoted Primary runs traffic cleanly until the first MEK rotation (SET KEY ... CONTAINER = ALL) or new encrypted PDB creation—which immediately fails with ORA-28407 because OKV rejects key writes from Read-Only endpoints."
      }
    },

    // Category 5: OKV Migration & HA (5 questions)
    {
      id: "IQ-24",
      category: "OKV Migration & HA",
      difficulty: "Principal",
      timerSeconds: 180,
      question: "Detail the end-to-end live migration of a 19c Multitenant CDB (CDB$ROOT + all open PDBs) from shared ASM/ACFS software keystores to Oracle Key Vault (OKV).",
      executiveAnswer: {
        summary: "Enroll all 4 RAC nodes into one shared OKV Virtual Wallet (FINCORE_TDE_WALLET), deploy per-node okvclient.jar and root.sh (liborapkcs.so) under POSIX $WALLET_ROOT/okv, upload ewallet.p12 (all CDB+PDB history) via okvutil upload, ensure all RW PDBs are OPEN, switch TDE_CONFIGURATION to OKV|FILE, run SET KEYSTORE OPEN FORCE KEYSTORE ... CONTAINER = ALL and SET KEY FORCE KEYSTORE ... CONTAINER = ALL, verify Standby, then switch to OKV.",
        keyPoints: [
          "If currently on ASM (+DATA), migrate WALLET_ROOT to consistent POSIX storage first (staging ewallet.p12/cwallet.sso via asmcmd cp) so $WALLET_ROOT/okv and $WALLET_ROOT/tde work across nodes.",
          "Upload full key history: okvutil upload -l <tde_dir> -t WALLET -g FINCORE_TDE_WALLET -v 2 so every historical CDB and PDB MEK exists in OKV.",
          "In Primary CDB$ROOT with ALL RW PDBs OPEN: ALTER SYSTEM SET TDE_CONFIGURATION='KEYSTORE_CONFIGURATION=OKV|FILE' SCOPE=BOTH SID='*' -> SET KEYSTORE OPEN FORCE KEYSTORE ... CONTAINER=ALL -> SET KEY FORCE KEYSTORE ... WITH BACKUP CONTAINER=ALL.",
          "Confirm Standby (also configured with OKV|FILE) sees every new CON_ID OKV key automatically, then transition TDE_CONFIGURATION to OKV (or keep OKV|FILE with node-local tde_seps)."
        ],
        commandSnippet: `ALTER SESSION SET CONTAINER = CDB$ROOT;\nALTER PLUGGABLE DATABASE ALL OPEN;\nALTER SYSTEM SET TDE_CONFIGURATION = 'KEYSTORE_CONFIGURATION=OKV|FILE' SCOPE = BOTH SID = '*';\nADMINISTER KEY MANAGEMENT SET KEYSTORE OPEN FORCE KEYSTORE IDENTIFIED BY "Okv_Pwd#2026" CONTAINER = ALL;\nADMINISTER KEY MANAGEMENT SET KEY FORCE KEYSTORE IDENTIFIED BY "Okv_Pwd#2026" WITH BACKUP USING 'okv_cdb_cutover' CONTAINER = ALL;`
      },
      redFlags: [
        "Switching directly to KEYSTORE_CONFIGURATION=OKV before uploading historical CDB/PDB keys with okvutil upload.",
        "Omitting CONTAINER = ALL during OKV|FILE open/set-key cutover (migrates only CDB$ROOT while leaving all PDBs stuck on FILE keys!).",
        "Leaving a PDB MOUNTED during cutover (leaves that CON_ID un-migrated)."
      ],
      followUp: {
        question: "Why must every RAC node install its own enrolled okvclient.jar package rather than sharing one $WALLET_ROOT/okv folder on ACFS?",
        answer: "Each RAC node is registered as a distinct OKV endpoint with its own TLS client certificate and audit identity. Sharing one node's certificate across multiple hosts violates mutual-TLS endpoint accountability and causes session/cache conflicts."
      }
    },
    {
      id: "IQ-25",
      category: "OKV Migration & HA",
      difficulty: "Staff / Architect",
      timerSeconds: 180,
      question: "Explain OKV|FILE vs. FILE|OKV in Multitenant, and describe an emergency rollback (REVERSE MIGRATE) from OKV back to software keystores—including the closed-PDB trap.",
      executiveAnswer: {
        summary: "OKV|FILE prioritizes OKV (used for forward migration or tde_seps auto-open), whereas FILE|OKV prioritizes FILE for rolling back from OKV to ewallet.p12 using SET ENCRYPTION KEY ... FORCE KEYSTORE REVERSE MIGRATE USING \"<okv_pwd>\" CONTAINER = ALL. Every RW PDB MUST be OPEN during reverse migration, or closed PDBs stay stuck in OPEN_NO_MASTER_KEY / ORA-28374 when later opened!",
        keyPoints: [
          "Step 1: Pause Data Guard Standby apply (APPLY-OFF) because reverse migration generates brand-new file-based MEKs.",
          "Step 2: Ensure ALL user PDBs are OPEN READ WRITE and switch to CDB$ROOT; set TDE_CONFIGURATION = 'KEYSTORE_CONFIGURATION=FILE|OKV' SCOPE=BOTH SID='*'.",
          "Step 3: Execute ADMINISTER KEY MANAGEMENT SET ENCRYPTION KEY IDENTIFIED BY \"<file_pwd>\" FORCE KEYSTORE REVERSE MIGRATE USING \"<okv_pwd>\" WITH BACKUP USING 'rev_from_okv' CONTAINER = ALL;.",
          "Step 4: Ensure any historical OKV-created keys are downloaded if needed (okvutil download), copy updated ewallet.p12 + cwallet.sso to Standby, set FILE on both Primary & Standby, and resume APPLY-ON."
        ],
        commandSnippet: `ALTER SESSION SET CONTAINER = CDB$ROOT;\nALTER PLUGGABLE DATABASE ALL OPEN;\nALTER SYSTEM SET TDE_CONFIGURATION = 'KEYSTORE_CONFIGURATION=FILE|OKV' SCOPE = BOTH SID = '*';\nADMINISTER KEY MANAGEMENT SET ENCRYPTION KEY\n  IDENTIFIED BY "File_Pwd#2026" FORCE KEYSTORE\n  REVERSE MIGRATE USING "Okv_Pwd#2026"\n  WITH BACKUP USING 'rev_from_okv'\n  CONTAINER = ALL;`
      },
      redFlags: [
        "Flipping TDE_CONFIGURATION directly to FILE without running REVERSE MIGRATE (blocks encrypted PDBs with ORA-28374!).",
        "Running REVERSE MIGRATE while a PDB is MOUNTED or omitting CONTAINER = ALL—causing that CON_ID to report OPEN_NO_MASTER_KEY / fail reads when opened under FILE mode."
      ],
      followUp: {
        question: "How do you recover if a single PDB (CON_ID=5) was accidentally MOUNTED during REVERSE MIGRATE and now reports OPEN_NO_MASTER_KEY / ORA-28374 after switching to FILE?",
        answer: "Temporarily restore FILE|OKV on CDB$ROOT so OKV remains reachable, open that specific PDB, switch into ALTER SESSION SET CONTAINER = pdb_risk; and execute SET ENCRYPTION KEY IDENTIFIED BY \"<file_pwd>\" FORCE KEYSTORE REVERSE MIGRATE USING \"<okv_pwd>\" WITH BACKUP; (or download its historical OKV keys via okvutil download and merge into ewallet.p12), verify all CON_IDs, then return to FILE."
      }
    },
    {
      id: "IQ-26",
      category: "OKV Migration & HA",
      difficulty: "Principal",
      timerSeconds: 150,
      question: "How does an HA Primary/Standby OKV pair behave during a Primary OKV outage across a busy Multi-PDB RAC cluster?",
      executiveAnswer: {
        summary: "Endpoints automatically fail over key-read/open requests to the Read-Only Standby OKV server configured in okvclient.ora (port 5696), while PKCS#11 persistent cache keeps open CDB/PDB workloads running across brief network drops. However, SET KEY ... CONTAINER = ALL rotations and new encrypted PDB key creations are rejected by Standby OKV until Primary OKV recovers or Standby OKV is promoted.",
        keyPoints: [
          "Existing CDB$ROOT and PDB queries/DML continue seamlessly because active DEKs reside in SGA and Standby OKV serves read lookups.",
          "Standby OKV enforces Read-Only split-brain protection: any SET KEY rotation or remote PDB clone trying to write a new MEK throws ORA-28407 until a Read-Write OKV primary is active.",
          "Verify okvclient.ora lists both Primary and Standby OKV servers plus an appropriate PKCS11_PERSISTENT_CACHE_TIMEOUT."
        ],
        commandSnippet: `cat /u01/app/oracle/admin/FINCORE_P/wallet/okv/conf/okvclient.ora\n/u01/app/oracle/admin/FINCORE_P/wallet/okv/bin/okvutil list -g FINCORE_TDE_WALLET -v 2`
      },
      redFlags: [
        "Expecting Read-Only Standby OKV to accept SET KEY ... CONTAINER = ALL mutations during Primary OKV downtime.",
        "Leaving only a single OKV server IP inside okvclient.ora."
      ],
      followUp: {
        question: "What happens if an entire Exadata cluster restarts cold while BOTH OKV appliances are unreachable?",
        answer: "If both OKV servers are unreachable beyond the persistent cache policy (or cold startup requires live KMIP TLS validation per security policy), the CDB fails to open OKV (ORA-28407) until at least one OKV node comes back online."
      }
    },
    {
      id: "IQ-27",
      category: "OKV Migration & HA",
      difficulty: "Senior",
      timerSeconds: 120,
      question: "Where does OKV's PKCS#11 library reside on Exadata Linux hosts, what exact filename is installed by root.sh, and what permissions trigger ORA-28407?",
      executiveAnswer: {
        summary: "OKV's root.sh installs /opt/oracle/extapi/64/hsm/oracle/1.0.0/liborapkcs.so (not liborapkcs11.so). Oracle strictly enforces secure root:oinstall ownership and non-world-writable permissions (755/644); chmod 777 or forgetting to run root.sh on RAC Node 2 triggers ORA-28407 across all containers on that node.",
        keyPoints: [
          "Because /opt/oracle/extapi is node-local, root.sh MUST run on every Primary and Standby Exadata compute node.",
          "World-writable permissions (777) on any parent directory or liborapkcs.so cause Oracle's dlopen security check to reject the library immediately.",
          "Troubleshoot independently of SQL*Plus via okvutil list -v 2 and check $WALLET_ROOT/okv/log/."
        ],
        commandSnippet: `ls -ld /opt/oracle/extapi /opt/oracle/extapi/64/hsm/oracle/1.0.0\nls -la /opt/oracle/extapi/64/hsm/oracle/1.0.0/liborapkcs.so`
      },
      redFlags: [
        "Running chmod 777 on /opt/oracle/extapi during troubleshooting (directly causes ORA-28407!).",
        "Running root.sh only on Node 1 in a 2-node or 8-node Exadata RAC."
      ],
      followUp: {
        question: "How does GV$ENCRYPTION_WALLET reflect a missing liborapkcs.so on Node 2 across a 5-container CDB?",
        answer: "INST_ID=1 shows STATUS=OPEN across CON_IDs 1, 3, 4, 5 while INST_ID=2 shows STATUS=CLOSED (or NOT_AVAILABLE) across all CON_IDs when queried with ORDER BY CON_ID, INST_ID."
      }
    },
    {
      id: "IQ-28",
      category: "OKV Migration & HA",
      difficulty: "Principal",
      timerSeconds: 150,
      question: "How do you configure unattended Exadata RAC CDB restarts with OKV without storing MEKs in ewallet.p12 or passwords in cleartext scripts?",
      executiveAnswer: {
        summary: "Create a node-local SEPS auto-open keystore ($WALLET_ROOT/tde_seps) containing ONLY the OKV_PASSWORD client secret on each RAC node, retain TDE_CONFIGURATION='KEYSTORE_CONFIGURATION=OKV|FILE', and open across all containers using IDENTIFIED BY EXTERNAL STORE CONTAINER = ALL.",
        keyPoints: [
          "tde_seps holds ZERO Master Encryption Keys—only the OKV endpoint credential registered via ADD SECRET '<okv_pwd>' FOR CLIENT 'OKV_PASSWORD' TO LOCAL AUTO_LOGIN KEYSTORE '.../tde_seps'.",
          "Because LOCAL AUTO_LOGIN binds cwallet.sso to the local host, run ADD SECRET locally on EVERY Primary and Standby RAC node.",
          "Preserves centralized kill-switch governance: disabling an endpoint in OKV Console immediately blocks future DB opens even with tde_seps present."
        ],
        commandSnippet: `-- Run on each RAC node from CDB$ROOT:\nALTER SESSION SET CONTAINER = CDB$ROOT;\nADMINISTER KEY MANAGEMENT ADD SECRET 'Okv_Endp0int_Pwd#2026'\n  FOR CLIENT 'OKV_PASSWORD'\n  TO LOCAL AUTO_LOGIN KEYSTORE '/u01/app/oracle/admin/FINCORE_P/wallet/tde_seps';\n\nADMINISTER KEY MANAGEMENT SET KEYSTORE OPEN\n  FORCE KEYSTORE IDENTIFIED BY EXTERNAL STORE CONTAINER = ALL;`
      },
      redFlags: [
        "Placing one LOCAL AUTO_LOGIN tde_seps cwallet.sso on shared ACFS/ASM (fails on Node 2!).",
        "Storing actual TDE MEKs inside tde_seps."
      ],
      followUp: {
        question: "When cloning an encrypted PDB remotely on an OKV + tde_seps CDB, what clause replaces KEYSTORE IDENTIFIED BY \"<pwd>\"?",
        answer: "Use KEYSTORE IDENTIFIED BY EXTERNAL STORE inside CREATE PLUGGABLE DATABASE ... FROM ...@dblink KEYSTORE IDENTIFIED BY EXTERNAL STORE; (ensure TDE_WALLET / OKV_PASSWORD secret is present in tde_seps)."
      }
    },

    // Category 6: Exadata Smart Scan & PDB Encryption (6 questions)
    {
      id: "IQ-29",
      category: "Exadata Smart Scan & PDB Encryption",
      difficulty: "Senior",
      timerSeconds: 150,
      question: "Walk through encrypting a 12 TB tablespace online inside PDB_PAYMENTS. What space/redo rules apply, and why does FILE_NAME_CONVERT fail with ORA-28437 on Exadata ASM?",
      executiveAnswer: {
        summary: "Switch into the target PDB (ALTER SESSION SET CONTAINER = pdb_payments;) and run ALTER TABLESPACE ... ENCRYPTION ONLINE USING 'AES256' ENCRYPT;—omitting FILE_NAME_CONVERT on OMF/ASM (otherwise ORA-28437). Oracle converts datafile-by-datafile, requiring free ASM/Standby +DATA space >= the largest single datafile plus FRA/redo headroom.",
        keyPoints: [
          "Must run inside the owning PDB container (CDB$ROOT cannot directly alter a PDB tablespace).",
          "Storage sizing: Free usable space on both Primary and Standby +DATA must exceed the largest single datafile in that tablespace (not 100% of all 12 TB simultaneously).",
          "Ensure STANDBY_FILE_MANAGEMENT=AUTO on Physical Standby FINCORE_S so shadow OMF datafiles replicate automatically; resume crashes with ENCRYPTION ONLINE FINISH ENCRYPT."
        ],
        commandSnippet: `ALTER SESSION SET CONTAINER = pdb_payments;\nALTER TABLESPACE CORE_TXN_DATA ENCRYPTION ONLINE USING 'AES256' ENCRYPT;\n-- If interrupted:\nALTER TABLESPACE CORE_TXN_DATA ENCRYPTION ONLINE FINISH ENCRYPT;`
      },
      redFlags: [
        "Executing ALTER TABLESPACE ... ENCRYPTION ONLINE in CDB$ROOT without ALTER SESSION SET CONTAINER = <pdb>.",
        "Passing FILE_NAME_CONVERT on OMF/ASM databases (triggers ORA-28437)."
      ],
      followUp: {
        question: "How do you monitor online tablespace encryption across multiple PDBs from CDB$ROOT?",
        answer: "Join V$CONTAINERS, V$TABLESPACE, and V$ENCRYPTED_TABLESPACES on CON_ID and TS#, and watch GV$SESSION_LONGOPS (filtering by CON_ID and OPNAME LIKE '%Encrypt%') to track datafile-by-datafile completion."
      }
    },
    {
      id: "IQ-30",
      category: "Exadata Smart Scan & PDB Encryption",
      difficulty: "Principal",
      timerSeconds: 150,
      question: "Explain how Exadata Storage Cells execute Smart Scan predicate offloading on TDE-encrypted PDB tablespaces. Does TDE disable Smart Scan?",
      executiveAnswer: {
        summary: "No—Exadata Smart Scan works at full speed on TDE-encrypted PDB tablespaces (COMPATIBLE >= 11.2.0.2). Compute nodes push ONLY the scoped Tablespace Encryption Key (never the CDB or PDB MEK) over RDS/RoCE to Storage Cells, which decrypt blocks in cell RAM via Intel AES-NI before Storage Index and WHERE predicate filtering.",
        keyPoints: [
          "Cryptographic isolation: Storage Cells NEVER see the Master Encryption Key in ewallet.p12 or OKV.",
          "Offload pipeline: Cell reads encrypted blocks -> AES-NI hardware decryption in cell RAM -> Storage Index / predicate filtering & column projection -> returns only matching unencrypted rows across the interconnect.",
          "Validate per PDB/CDB via GV$SYSSTAT ('cell physical IO bytes eligible for predicate offload' vs 'cell physical IO interconnect bytes returned by smart scan')."
        ],
        commandSnippet: `SELECT inst_id, name, ROUND(value/1024/1024/1024, 2) AS gb\nFROM gv$sysstat\nWHERE name LIKE 'cell physical IO%offload%'\n   OR name = 'cell physical IO interconnect bytes returned by smart scan'\nORDER BY name, inst_id;`
      },
      redFlags: [
        "Claiming TDE disables Exadata Smart Scan and forces encrypted blocks back to the DB compute tier.",
        "Saying DB nodes push the PDB Master Encryption Key to Storage Cells."
      ],
      followUp: {
        question: "In a consolidated CDB with 10 PDBs, can a Storage Cell use one PDB's tablespace key to decrypt another PDB?",
        answer: "No—tablespace keys are scoped per tablespace/datafile request in cell memory for the active scan, enforcing strict block-level isolation across PDBs."
      }
    },
    {
      id: "IQ-31",
      category: "Exadata Smart Scan & PDB Encryption",
      difficulty: "Principal",
      timerSeconds: 150,
      question: "How do Hybrid Columnar Compression (HCC) and TDE interact in an Exadata PDB? Which happens first on writes vs. Smart Scan reads?",
      executiveAnswer: {
        summary: "Oracle always compresses FIRST with HCC and encrypts SECOND with TDE on writes, preserving full 10x–15x compression ratios. During Smart Scan reads, Exadata Storage Cells decrypt FIRST via AES-NI and then decompress HCC columns before evaluating WHERE predicates.",
        keyPoints: [
          "Write path (DB compute tier): Plaintext rows -> HCC Compression Unit (CU) -> TDE AES-256 block encryption -> ASM Exadata cells.",
          "Read path (Storage Cell): Encrypted CU -> Intel AES-NI decryption -> HCC column decompression -> Smart Scan predicate pushdown.",
          "Watchpoints: Bulk loads / CTAS / ALTER TABLE MOVE ONLINE inside a PDB burn DB compute CPU for compression + encryption and generate heavy redo; monitor Cell CPU (CellCLI CL_CPUT) during peak Smart Scans."
        ],
        commandSnippet: `ALTER SESSION SET CONTAINER = pdb_wealth;\nSELECT table_name, compression, compress_for FROM dba_tables WHERE tablespace_name = 'ARCHIVE_HCC_TS';\nSELECT t.name, e.encryptionalg, e.encryptedts FROM v$tablespace t JOIN v$encrypted_tablespaces e ON t.ts#=e.ts#;`
      },
      redFlags: [
        "Stating that TDE encrypts before HCC compresses (ciphertext has maximum entropy and cannot be compressed!).",
        "Believing HCC + TDE forces decompression back onto the Exadata DB compute nodes."
      ],
      followUp: {
        question: "Why should you verify HCC table compression attributes before running ENCRYPTION ONLINE on an archival PDB tablespace?",
        answer: "ENCRYPTION ONLINE clones existing already-compressed HCC blocks and encrypts them at the datafile block level without decompressing/recompressing—keeping HCC ratios intact—whereas CTAS/MOVE re-compresses and re-encrypts at the row layer."
      }
    },
    {
      id: "IQ-32",
      category: "Exadata Smart Scan & PDB Encryption",
      difficulty: "Senior",
      timerSeconds: 150,
      question: "How does RMAN handle encrypted PDB backups, PDB Point-In-Time Recovery (PITR), and DUPLICATE PLUGGABLE DATABASE—and why is global RMAN software encryption an anti-pattern?",
      executiveAnswer: {
        summary: "RMAN backs up TDE-encrypted PDB blocks already encrypted on disk, so enabling CONFIGURE ENCRYPTION FOR DATABASE ON triggers wasteful double encryption on DB compute CPUs. For PDB PITR, DUPLICATE, or auxiliary restores, the target/auxiliary CDB keystore MUST contain every historical MEK active when those PDB backups and redo logs were created.",
        keyPoints: [
          "RMAN never backs up ewallet.p12 or OKV keys inside controlfile autobackups or PDB backupsets.",
          "During RMAN PDB PITR (RECOVER PLUGGABLE DATABASE ... UNTIL TIME) or DUPLICATE PLUGGABLE DATABASE, RMAN spins up an auxiliary CDB instance that requires access to WALLET_ROOT and the exact historical PDB MEKs.",
          "Use explicit RMAN backup encryption ONLY if an unencrypted tablespace remains or compliance mandates an external tape-transport passphrase (SET ENCRYPTION IDENTIFIED BY ... ONLY)."
        ],
        commandSnippet: `RMAN> SHOW ENCRYPTION FOR DATABASE;\n-- Restoring an encrypted PDB to a specific point in time:\nRMAN> RUN {\n  SET UNTIL TIME "TO_DATE('2026-12-01 09:00:00','YYYY-MM-DD HH24:MI:SS')";\n  RESTORE PLUGGABLE DATABASE pdb_payments;\n  RECOVER PLUGGABLE DATABASE pdb_payments;\n}`
      },
      redFlags: [
        "Turning on RMAN CONFIGURE ENCRYPTION FOR DATABASE ON across already-TDE CDBs without understanding the double-encryption CPU hit.",
        "Forgetting to configure WALLET_ROOT / keystore access on an auxiliary/new host before RMAN RESTORE/DUPLICATE PLUGGABLE DATABASE."
      ],
      followUp: {
        question: "If PDB_WEALTH was in Isolated Mode when its RMAN backup was taken, what keystore must be available for PDB PITR?",
        answer: "Both CDB$ROOT's keystore (if CDB objects are restored) AND PDB_WEALTH's specific isolated keystore ($WALLET_ROOT/<PDB_GUID>/tde) containing its historical MEKs must be restored and open on the target/auxiliary instance."
      }
    },
    {
      id: "IQ-33",
      category: "Exadata Smart Scan & PDB Encryption",
      difficulty: "Senior",
      timerSeconds: 120,
      question: "How do Data Pump (expdp/impdp) exports and imports behave against encrypted PDBs, and how do you safely move data from Prod PDB to UAT PDB?",
      executiveAnswer: {
        summary: "Data Pump connects directly to the PDB service name, reads plaintext rows via SQL, and writes PLAINTEXT dumpfiles unless ENCRYPTION=ALL is specified. For cross-environment Prod -> UAT PDB refreshes, use ENCRYPTION_MODE=PASSWORD so UAT does not need Prod's Master Encryption Key.",
        keyPoints: [
          "Always target the PDB service name (e.g., system@pdb_payments_svc) rather than CDB$ROOT when exporting PDB schemas.",
          "Never run expdp without ENCRYPTION=ALL on banking data—tablespace TDE does NOT encrypt .dmp files automatically.",
          "When impdp loads into a UAT PDB configured with ENCRYPT_NEW_TABLESPACES=ALWAYS, Oracle transparently encrypts all imported blocks with UAT's own tablespace key and MEK."
        ],
        commandSnippet: `expdp system@pdb_payments_svc DIRECTORY=dp_dir DUMPFILE=payments_%U.dmp \\\n  SCHEMAS=CORE_BANK ENCRYPTION=ALL ENCRYPTION_MODE=PASSWORD \\\n  ENCRYPTION_PASSWORD="Transfer_Secret#2026"`
      },
      redFlags: [
        "Assuming expdp from a TDE-encrypted PDB automatically produces encrypted .dmp files.",
        "Using ENCRYPTION_MODE=TRANSPARENT when exporting from Prod PDB to an isolated UAT CDB that lacks Prod's wallet."
      ],
      followUp: {
        question: "When would you use ENCRYPTION_MODE=DUAL on a Data Pump export from a PDB?",
        answer: "DUAL embeds both a wallet-encrypted key and a password-encrypted key inside the .dmp header—allowing Prod (with wallet open) to import transparently without typing the password, while DR/UAT (without Prod's wallet) can import using ENCRYPTION_PASSWORD."
      }
    },
    {
      id: "IQ-34",
      category: "Exadata Smart Scan & PDB Encryption",
      difficulty: "Principal",
      timerSeconds: 150,
      question: "How does Oracle GoldenGate Integrated Extract interact with TDE-encrypted PDBs in a 19c Multitenant CDB?",
      executiveAnswer: {
        summary: "GoldenGate Integrated Extract registers at CDB$ROOT and attaches to an inbound LogMiner server inside the CDB, automatically capturing across multiple PDBs using CDB$ROOT's open keystore (or OKV). In Isolated Mode, LogMiner requires every captured isolated PDB's keystore to be open as well.",
        keyPoints: [
          "Integrated Extract leverages the database's active SGA keystore/OKV session via LogMiner inside CDB$ROOT—transparently decrypting encrypted redo vectors from United Mode PDBs.",
          "Classic Extract (reading ASM/redo directly outside LogMiner) is deprecated for Multitenant and struggles with complex CDB/PDB keystore layouts; Integrated Extract is mandatory.",
          "Ensure GoldenGate trail encryption (ENCRYPTTRAIL AES256) protects extracted banking transactions once written out of database memory to disk trails."
        ],
        commandSnippet: `-- Register Integrated Extract at CDB$ROOT for PDB capture:\nGGSCI> DBLOGIN USERIDALIAS ggadmin_cdb_root\nGGSCI> REGISTER EXTRACT ext_fin DATABASE CONTAINER (pdb_payments, pdb_wealth)`
      },
      redFlags: [
        "Trying to run legacy Classic Extract directly on ASM redo for 19c Multitenant TDE PDBs.",
        "Forgetting to enable trail file encryption (ENCRYPTTRAIL) after GoldenGate decrypts TDE redo records."
      ],
      followUp: {
        question: "What happens to GoldenGate Integrated Extract if a captured PDB rotates its MEK via SET KEY ... CONTAINER = ALL?",
        answer: "Because Integrated Extract runs inside CDB$ROOT through LogMiner while the CDB/OKV keystore already holds both historical and newly rotated KEY_IDs, LogMiner seamlessly decrypts redo vectors across the rotation boundary without Extract abending."
      }
    }
  ],

  incidentLabs: [
    {
      id: "LAB-01",
      errorCode: "ORA-28374",
      severity: "SEV-1 Pager",
      title: "Standby MRP0 Halted After Creating & Keying New Encrypted PDB on Primary",
      layer: "Physical Standby CDB (FINCORE_S · MRP0)",
      symptoms: [
        "DBA provisioned a new PDB (PDB_TREASURY, CON_ID=6) on Primary FINCORE_P and ran SET KEY inside it (or CONTAINER=ALL).",
        "Within seconds, Data Guard Broker alerts ORA-16766 / Redo Apply stopped on FINCORE_S.",
        "Standby alert log shows MRP0 crashed with ORA-28374: typed master key not found in wallet."
      ],
      alertLogSnippet: `Errors in file /u01/app/oracle/diag/rdbms/fincore_s/FINCORS1/trace/FINCORS1_pr00_51290.trc:\nORA-28374: typed master key not found in wallet\nMRP0: Background Media Recovery terminated with error 28374\nManaged Standby Recovery not using Real Time Apply`,
      diagnosticQueries: [
        {
          title: "1. Audit Standby Wallet Across All CON_IDs & RAC Nodes",
          sql: `SELECT inst_id, con_id, wrl_type, wrl_parameter, status, wallet_type, keystore_mode\nFROM gv$encryption_wallet\nORDER BY con_id, inst_id;`,
          output: `INST_ID 1 | CON_ID 1 | FILE | /acfs_tde/FINCORE_S/wallet/tde/ | OPEN | AUTOLOGIN | NONE\nINST_ID 2 | CON_ID 1 | FILE | /acfs_tde/FINCORE_S/wallet/tde/ | OPEN | AUTOLOGIN | NONE\nINST_ID 1 | CON_ID 3 | FILE | /acfs_tde/FINCORE_S/wallet/tde/ | OPEN | AUTOLOGIN | UNITED\nINST_ID 1 | CON_ID 6 | FILE | /acfs_tde/FINCORE_S/wallet/tde/ | OPEN | AUTOLOGIN | UNITED`
        },
        {
          title: "2. Compare V$ENCRYPTION_KEYS by CON_ID Between Primary and Standby",
          sql: `SELECT con_id, key_id, tag, activation_time FROM v$encryption_keys ORDER BY con_id, activation_time DESC;`,
          output: `PRIMARY (FINCORE_P):\nCON_ID 6 (PDB_TREASURY) | KEY_ID: AzP9kL22rT...m84 | TAG: init_treasury | ACTIVATED: 2026-12-01 15:12:04\n\nSTANDBY (FINCORE_S):\n(Zero rows for CON_ID 6 / KEY_ID AzP9kL22rT...m84 missing from Standby ewallet.p12!)`
        }
      ],
      quiz: {
        prompt: "What caused Standby MRP0 to terminate immediately with ORA-28374 after PDB_TREASURY was created and keyed on Primary?",
        options: [
          {
            id: "a",
            text: "Standby's keystore is CLOSED on INST_ID 1.",
            isCorrect: false,
            feedback: "Incorrect: GV$ENCRYPTION_WALLET confirms Standby's keystore is OPEN and AUTOLOGIN. A closed wallet causes ORA-28365, not ORA-28374."
          },
          {
            id: "b",
            text: "Creating and keying PDB_TREASURY on Primary wrote a new KEY_ID redo marker (AzP9kL22rT...m84) without exporting/shipping the MEK bytes; because file-based Standby lacked that key in its ewallet.p12, MRP0 aborted.",
            isCorrect: true,
            feedback: "Spot on! Redo logs never transmit MEKs. Whenever a new PDB is keyed or an existing CDB rotates keys on a file-based Data Guard Primary, you must pause MRP0 and sync/merge Primary's updated wallet to Standby before MRP0 applies that redo."
          },
          {
            id: "c",
            text: "PDB_TREASURY requires Isolated Mode on Physical Standby.",
            isCorrect: false,
            feedback: "Incorrect: United Mode supports multi-PDB Data Guard seamlessly once ewallet.p12/cwallet.sso (or shared OKV) contains the new PDB's KEY_ID."
          },
          {
            id: "d",
            text: "STANDBY_FILE_MANAGEMENT was set to AUTO.",
            isCorrect: false,
            feedback: "Incorrect: STANDBY_FILE_MANAGEMENT=AUTO is required for PDB datafile creation—the failure here is specifically missing key material (ORA-28374)."
          }
        ]
      },
      recoverySteps: [
        {
          step: "1. Confirm Standby Apply Is Paused in Data Guard Broker",
          detail: "Set FINCORE_S to APPLY-OFF so MRP0 stays idle during wallet reconciliation.",
          code: `dgmgrl / "EDIT DATABASE 'FINCORE_S' SET STATE='APPLY-OFF';"`
        },
        {
          step: "2. Back Up Standby Wallet & Merge Primary Keystore Into Standby (CDB$ROOT)",
          detail: "Stage Primary's updated ewallet.p12 on Standby and run MERGE KEYSTORE from Standby CDB$ROOT.",
          code: `cp -p /acfs_tde/FINCORE_S/wallet/tde/ewallet.p12 /u01/app/oracle/admin/FINCORE_S/tde_backups/ewallet.p12.pre_pdb6\nscp /acfs_tde/FINCORE_P/wallet/tde/ewallet.p12 oracle@exa2dbadm01:/tmp/pri_stage/\n\n-- In Standby SQL*Plus (CDB$ROOT):\nALTER SESSION SET CONTAINER = CDB$ROOT;\nADMINISTER KEY MANAGEMENT MERGE KEYSTORE '/tmp/pri_stage'\n  IDENTIFIED BY "Str0ng_Swiss_TDE_Pwd#2026"\n  INTO EXISTING KEYSTORE '/acfs_tde/FINCORE_S/wallet/tde'\n  IDENTIFIED BY "Str0ng_Swiss_TDE_Pwd#2026"\n  WITH BACKUP USING 'fix_pdb6_28374';`
        },
        {
          step: "3. Refresh cwallet.sso & Reload Standby SGA Wallet Cache",
          detail: "Regenerate standard Auto-Login (omit LOCAL) and bounce Standby rolling if SGA cache doesn't show CON_ID=6 key immediately.",
          code: `ALTER SESSION SET CONTAINER = CDB$ROOT;\nADMINISTER KEY MANAGEMENT CREATE AUTO_LOGIN KEYSTORE\n  FROM KEYSTORE '/acfs_tde/FINCORE_S/wallet/tde'\n  IDENTIFIED BY "Str0ng_Swiss_TDE_Pwd#2026";\n-- Verify V$ENCRYPTION_KEYS shows AzP9kL22rT...m84 across CON_ID 6, rolling bounce Standby if needed.`
        },
        {
          step: "4. Resume Data Guard Apply & Verify Zero Lag",
          detail: "Re-enable APPLY-ON and confirm MRP0 applies past sequence without error.",
          code: `dgmgrl / "EDIT DATABASE 'FINCORE_S' SET STATE='APPLY-ON';"\ndgmgrl / "SHOW DATABASE 'FINCORE_S';"`
        }
      ]
    },
    {
      id: "LAB-02",
      errorCode: "ORA-28374 / PLUG",
      severity: "SEV-1 Pager",
      title: "Newly Plugged-In PDB Opens RESTRICTED With Missing Master Encryption Key",
      layer: "Primary CDB (FINCORE_P · PDB_WEALTH Unplug/Plug)",
      symptoms: [
        "DBA unplugged encrypted PDB_WEALTH from a legacy CDB and plugged it into FINCORE_P using CREATE PLUGGABLE DATABASE ... USING.",
        "ALTER PLUGGABLE DATABASE PDB_WEALTH OPEN completed with warning: 'opened with errors' (RESTRICTED = YES).",
        "Applications cannot connect and SYS queries inside PDB_WEALTH fail with ORA-28374."
      ],
      alertLogSnippet: `PDB_WEALTH(4): Pluggable database PDB_WEALTH opened read write with restrictions.\nPDB_WEALTH(4): ORA-28374: typed master key not found in wallet`,
      diagnosticQueries: [
        {
          title: "1. Check PDB Open Mode, Restricted Flag & Plug-In Violations",
          sql: `SELECT con_id, name, open_mode, restricted FROM v$pdbs WHERE name = 'PDB_WEALTH';\nSELECT name, type, status, message, action FROM pdb_plug_in_violations WHERE name = 'PDB_WEALTH' AND status <> 'RESOLVED';`,
          output: `CON_ID 4 | PDB_WEALTH | READ WRITE | YES\n\nVIOLATION: Sync PDB / Wallet Key Needed | TYPE: ERROR | STATUS: PENDING\nMESSAGE: TDE master encryption key needed for PDB_WEALTH (KEY_ID: BvR7pQ19xW...e12)`
        },
        {
          title: "2. Inspect CDB Wallet State Across CON_IDs",
          sql: `SELECT inst_id, con_id, wrl_type, status, wallet_type, keystore_mode\nFROM gv$encryption_wallet\nORDER BY con_id, inst_id;`,
          output: `INST_ID 1 | CON_ID 1 | FILE | OPEN | AUTOLOGIN | NONE\nINST_ID 1 | CON_ID 4 | FILE | OPEN_NO_MASTER_KEY | AUTOLOGIN | UNITED`
        }
      ],
      quiz: {
        prompt: "Why did PDB_WEALTH open in RESTRICTED mode and fail reads with ORA-28374 after plugging into FINCORE_P?",
        options: [
          {
            id: "a",
            text: "The DBA plugged PDB_WEALTH's XML/datafiles into FINCORE_P without importing the PDB's exported TDE key file (IMPORT ENCRYPTION KEYS) into the target keystore.",
            isCorrect: true,
            feedback: "Correct! Unplugging an encrypted PDB does not export its MEK into the XML file. Without running EXPORT ENCRYPTION KEYS on source and IMPORT ENCRYPTION KEYS inside the target PDB (or sharing the same OKV virtual wallet), the PDB opens RESTRICTED with 'Wallet Key Needed' and ORA-28374."
          },
          {
            id: "b",
            text: "FINCORE_P used United Mode instead of Isolated Mode.",
            isCorrect: false,
            feedback: "Incorrect: Plugging into United Mode works cleanly once IMPORT ENCRYPTION KEYS loads the PDB's historical MEKs into CDB$ROOT's keystore."
          },
          {
            id: "c",
            text: "You must run SET KEY ... CONTAINER = ALL in CDB$ROOT instead of importing the old key.",
            isCorrect: false,
            feedback: "Dangerous! Generating a brand new key without importing the source PDB's original MEK leaves existing encrypted tablespace DEKs un-decryptable!"
          },
          {
            id: "d",
            text: "PDB_WEALTH was unplugged while CLOSED.",
            isCorrect: false,
            feedback: "Incorrect: PDBs MUST be closed before UNPLUG; the missing step was EXPORT/IMPORT ENCRYPTION KEYS."
          }
        ]
      },
      recoverySteps: [
        {
          step: "1. Ensure Exported Key File Exists From Source PDB",
          detail: "If not yet exported from source CDB (or source backup wallet), export keys inside source PDB with EXPORT ENCRYPTION KEYS.",
          code: `-- On Source PDB (before drop):\nALTER SESSION SET CONTAINER = pdb_wealth;\nADMINISTER KEY MANAGEMENT EXPORT ENCRYPTION KEYS\n  WITH SECRET "Export_Sec#2026"\n  TO '/tmp/pdb_wealth_keys.p12'\n  FORCE KEYSTORE IDENTIFIED BY "Src_Wallet_Pwd#2026";`
        },
        {
          step: "2. Import Keys Inside Target PDB_WEALTH Container",
          detail: "Switch into PDB_WEALTH on FINCORE_P and import the key file with FORCE KEYSTORE and WITH BACKUP.",
          code: `ALTER SESSION SET CONTAINER = pdb_wealth;\nADMINISTER KEY MANAGEMENT IMPORT ENCRYPTION KEYS\n  WITH SECRET "Export_Sec#2026"\n  FROM '/tmp/pdb_wealth_keys.p12'\n  FORCE KEYSTORE IDENTIFIED BY "Str0ng_Swiss_TDE_Pwd#2026"\n  WITH BACKUP USING 'import_pdb_wealth';`
        },
        {
          step: "3. Bounce PDB_WEALTH to Clear RESTRICTED Mode & Verify",
          detail: "Close and reopen PDB_WEALTH across all RAC instances; confirm RESTRICTED = NO and GV$ENCRYPTION_WALLET = OPEN.",
          code: `ALTER SESSION SET CONTAINER = CDB$ROOT;\nALTER PLUGGABLE DATABASE pdb_wealth CLOSE IMMEDIATE INSTANCES = ALL;\nALTER PLUGGABLE DATABASE pdb_wealth OPEN INSTANCES = ALL;\nSELECT inst_id, con_id, status, wallet_type, keystore_mode FROM gv$encryption_wallet ORDER BY con_id, inst_id;`
        }
      ]
    },
    {
      id: "LAB-03",
      errorCode: "OPEN_NO_MASTER_KEY",
      severity: "SEV-2 Critical",
      title: "Single CON_ID Stuck in OPEN_NO_MASTER_KEY After CDB-Wide SET KEY / Reverse Migration",
      layer: "Primary CDB (FINCORE_P · CON_ID 5 PDB_RISK)",
      symptoms: [
        "Engineers performed an initial CDB keying (or OKV REVERSE MIGRATE ... CONTAINER = ALL) over the weekend.",
        "CDB$ROOT, PDB_PAYMENTS, and PDB_WEALTH are healthy, but when PDB_RISK (CON_ID=5) opens Monday morning, creating an encrypted tablespace fails with ORA-28361 / ORA-28374.",
        "GV$ENCRYPTION_WALLET shows STATUS = OPEN_NO_MASTER_KEY strictly for CON_ID = 5."
      ],
      alertLogSnippet: `SQL> ALTER TABLESPACE RISK_CALC ENCRYPTION ONLINE USING 'AES256' ENCRYPT;\nERROR at line 1:\nORA-28361: master key not yet set\n(Note: During CDB SET KEY ... CONTAINER=ALL, alert log noted PDB_RISK was MOUNTED / skipped or ORA-46663!)`,
      diagnosticQueries: [
        {
          title: "1. Inspect GV$ENCRYPTION_WALLET Ordered by CON_ID, INST_ID",
          sql: `SELECT inst_id, con_id, wrl_type, status, wallet_type, keystore_mode\nFROM gv$encryption_wallet\nORDER BY con_id, inst_id;`,
          output: `INST_ID 1 | CON_ID 1 | FILE | OPEN               | AUTOLOGIN | NONE\nINST_ID 2 | CON_ID 1 | FILE | OPEN               | AUTOLOGIN | NONE\nINST_ID 1 | CON_ID 3 | FILE | OPEN               | AUTOLOGIN | UNITED\nINST_ID 2 | CON_ID 3 | FILE | OPEN               | AUTOLOGIN | UNITED\nINST_ID 1 | CON_ID 4 | FILE | OPEN               | AUTOLOGIN | UNITED\nINST_ID 2 | CON_ID 4 | FILE | OPEN               | AUTOLOGIN | UNITED\nINST_ID 1 | CON_ID 5 | FILE | OPEN_NO_MASTER_KEY | AUTOLOGIN | UNITED\nINST_ID 2 | CON_ID 5 | FILE | OPEN_NO_MASTER_KEY | AUTOLOGIN | UNITED`
        },
        {
          title: "2. Cross-Check V$PDBS & V$ENCRYPTION_KEYS by CON_ID",
          sql: `SELECT p.con_id, p.name, p.open_mode, COUNT(k.key_id) AS key_count\nFROM v$pdbs p LEFT JOIN v$encryption_keys k ON p.con_id = k.con_id\nGROUP BY p.con_id, p.name, p.open_mode ORDER BY p.con_id;`,
          output: `CON_ID 3 | PDB_PAYMENTS | READ WRITE | 2 keys\nCON_ID 4 | PDB_WEALTH   | READ WRITE | 2 keys\nCON_ID 5 | PDB_RISK     | READ WRITE | 0 keys (was MOUNTED during weekend SET KEY / REVERSE MIGRATE!)`
        }
      ],
      quiz: {
        prompt: "Why does CON_ID = 5 (PDB_RISK) report STATUS = OPEN_NO_MASTER_KEY while CON_IDs 1, 3, and 4 report STATUS = OPEN?",
        options: [
          {
            id: "a",
            text: "PDB_RISK was MOUNTED (closed) when SET KEY ... CONTAINER = ALL (or REVERSE MIGRATE ... CONTAINER = ALL) ran—or a DBA omitted CONTAINER = ALL—so PDB_RISK never received an active MEK in the keystore.",
            isCorrect: true,
            feedback: "Spot on! CONTAINER = ALL only sets/rotates master keys for PDBs that are OPEN READ WRITE at execution time (and omitting CONTAINER = ALL defaults to CONTAINER = CURRENT!). Closed MOUNTED PDBs are skipped and later show OPEN_NO_MASTER_KEY."
          },
          {
            id: "b",
            text: "PDB_RISK uses Isolated Mode and therefore never uses a master key.",
            isCorrect: false,
            feedback: "Incorrect: GV$ENCRYPTION_WALLET explicitly reports KEYSTORE_MODE = UNITED for CON_ID 5, and Isolated PDBs still require their own MEK."
          },
          {
            id: "c",
            text: "cwallet.sso only caches keys for the first 4 CON_IDs.",
            isCorrect: false,
            feedback: "Incorrect: Keystores support hundreds of PDBs simultaneously."
          },
          {
            id: "d",
            text: "You must recreate PDB_RISK from PDB$SEED.",
            isCorrect: false,
            feedback: "Incorrect: You simply generate/activate (or reverse-migrate) the MEK for CON_ID 5 inside PDB_RISK!"
          }
        ]
      },
      recoverySteps: [
        {
          step: "1. Pause Data Guard Standby MRP0 (If Using File-Based Data Guard)",
          detail: "Always pause APPLY-OFF before setting a new PDB key when Physical Standby uses file wallets.",
          code: `dgmgrl / "EDIT DATABASE 'FINCORE_S' SET STATE='APPLY-OFF';"`
        },
        {
          step: "2. Set Master Key Specifically Inside Open PDB_RISK (or CONTAINER = ALL)",
          detail: "With PDB_RISK OPEN READ WRITE, switch into PDB_RISK and run SET KEY FORCE KEYSTORE WITH BACKUP (or if post-OKV rollback, briefly set FILE|OKV and reverse-migrate PDB_RISK!).",
          code: `ALTER SESSION SET CONTAINER = pdb_risk;\nADMINISTER KEY MANAGEMENT SET KEY\n  FORCE KEYSTORE\n  IDENTIFIED BY "Str0ng_Swiss_TDE_Pwd#2026"\n  WITH BACKUP USING 'init_pdb_risk_mek';`
        },
        {
          step: "3. Verify All CON_IDs Report OPEN & Sync Standby",
          detail: "Confirm CON_ID = 5 transitions to OPEN in GV$ENCRYPTION_WALLET across both RAC nodes; sync updated wallet to Standby before APPLY-ON.",
          code: `SELECT inst_id, con_id, wrl_type, status, wallet_type, keystore_mode\nFROM gv$encryption_wallet\nORDER BY con_id, inst_id;`
        }
      ]
    },
    {
      id: "LAB-04",
      errorCode: "ORA-46697 / 46659",
      severity: "SEV-2 Critical",
      title: "Remote DB-Link PDB Clone Fails With Missing Keystore Password & Key Not Found",
      layer: "Target CDB (FINCORE_UAT · Remote Clone From FINCORE_P)",
      symptoms: [
        "Engineer attempts to clone encrypted PDB_PAYMENTS over a DB link into UAT CDB.",
        "First attempt fails immediately with ORA-46697: Keystore password required.",
        "After adding KEYSTORE IDENTIFIED BY, second attempt fails with ORA-17628 / ORA-46659: master encryption keys for the given PDB not found."
      ],
      alertLogSnippet: `Attempt 1: ORA-46697: Keystore password required\nAttempt 2: ORA-17628: Oracle error 46659 returned by remote Oracle server\nORA-46659: master encryption keys for the given PDB not found`,
      diagnosticQueries: [
        {
          title: "1. Check Source PDB Encryption Keys on FINCORE_P",
          sql: `ALTER SESSION SET CONTAINER = pdb_payments;\nSELECT con_id, key_id, creator_pdbid, activation_time FROM v$encryption_keys ORDER BY activation_time DESC;`,
          output: `CON_ID 3 | KEY_ID: <shared_from_prior_clone> | CREATOR_PDBID: 2 (PDB_PAYMENTS was itself cloned earlier and never rekeyed locally!)`
        },
        {
          title: "2. Check Target CDB$ROOT Keystore State",
          sql: `SELECT inst_id, con_id, wrl_type, status, wallet_type, keystore_mode\nFROM gv$encryption_wallet\nORDER BY con_id, inst_id;`,
          output: `INST_ID 1 | CON_ID 1 | FILE | OPEN | AUTOLOGIN | NONE`
        }
      ],
      quiz: {
        prompt: "What dual-stage issue produced ORA-46697 first and ORA-46659 second during remote PDB cloning?",
        options: [
          {
            id: "a",
            text: "First, cloning an encrypted PDB over a DB link requires KEYSTORE IDENTIFIED BY \"<target_pwd>\" (ORA-46697). Second, the source PDB had only an inherited/shared key and lacked its own dedicated MEK (ORA-46659), requiring a source PDB SET KEY or INCLUDING SHARED KEYS.",
            isCorrect: true,
            feedback: "Spot on! Encrypted remote clones require KEYSTORE IDENTIFIED BY \"<target_pwd>\" (or EXTERNAL STORE for OKV/SEPS). And if the source PDB never had its own dedicated SET KEY after an earlier clone, Oracle raises ORA-46659 unless you rekey the source PDB first or specify INCLUDING SHARED KEYS."
          },
          {
            id: "b",
            text: "DB links cannot transfer encrypted tablespaces without turning off TDE on source first.",
            isCorrect: false,
            feedback: "Incorrect: Oracle natively supports remote cloning of TDE-encrypted PDBs over DB links."
          },
          {
            id: "c",
            text: "KEYSTORE IDENTIFIED BY must pass the DB link user's password instead of the target wallet password.",
            isCorrect: false,
            feedback: "Incorrect: KEYSTORE IDENTIFIED BY takes the TARGET CDB's keystore password (or EXTERNAL STORE)."
          },
          {
            id: "d",
            text: "The source PDB must be closed (MOUNTED) during remote hot cloning.",
            isCorrect: false,
            feedback: "Incorrect: 19c supports online hot cloning of open READ WRITE PDBs."
          }
        ]
      },
      recoverySteps: [
        {
          step: "1. Generate a Dedicated MEK on Source PDB (Preferred Clean Fix)",
          detail: "Connect inside the source PDB on FINCORE_P (pause source DG apply first if file-based) and run SET KEY so CREATOR_PDBID matches the source PDB.",
          code: `ALTER SESSION SET CONTAINER = pdb_payments;\nADMINISTER KEY MANAGEMENT SET KEY\n  FORCE KEYSTORE IDENTIFIED BY "Src_Pwd#2026"\n  WITH BACKUP USING 'pre_clone_rekey';`
        },
        {
          step: "2. Execute Remote Clone in Target CDB$ROOT With KEYSTORE Clause",
          detail: "Supply Target CDB's keystore password (or EXTERNAL STORE if OKV/SEPS, optionally INCLUDING SHARED KEYS if historical shared keys exist).",
          code: `ALTER SESSION SET CONTAINER = CDB$ROOT;\nCREATE PLUGGABLE DATABASE pdb_payments_uat\n  FROM pdb_payments@fincore_prod_link\n  KEYSTORE IDENTIFIED BY "Uat_Target_Pwd#2026"\n  INCLUDING SHARED KEYS;`
        },
        {
          step: "3. Open Cloned PDB Across Target RAC & Verify GV$ENCRYPTION_WALLET",
          detail: "Open all instances and confirm STATUS = OPEN and KEYSTORE_MODE = UNITED.",
          code: `ALTER PLUGGABLE DATABASE pdb_payments_uat OPEN INSTANCES = ALL;\nSELECT inst_id, con_id, status, wallet_type, keystore_mode FROM gv$encryption_wallet ORDER BY con_id, inst_id;`
        }
      ]
    },
    {
      id: "LAB-05",
      errorCode: "ORA-28353 / RAC",
      severity: "SEV-1 Pager",
      title: "RAC Split-Brain: Node 2 CLOSED Across All CON_IDs While Node 1 Is OPEN_AUTOLOGIN",
      layer: "Primary Exadata RAC (FINCORE1 vs FINCORE2)",
      symptoms: [
        "FINCORE1 shows STATUS=OPEN and WALLET_TYPE=AUTOLOGIN across CDB$ROOT and all PDBs.",
        "FINCORE2 restarted during patching and shows STATUS=CLOSED / UNKNOWN across CON_IDs 1, 3, 4, 5.",
        "Application connections routed to FINCORE2 fail with ORA-28365."
      ],
      alertLogSnippet: `Instance FINCORE2 startup warning:\nORA-28353: failed to open wallet (auto-login cwallet.sso validation failed on host exa1dbadm02)`,
      diagnosticQueries: [
        {
          title: "1. Query GV$ENCRYPTION_WALLET Ordered by CON_ID, INST_ID",
          sql: `SELECT inst_id, con_id, wrl_type, wrl_parameter, status, wallet_type, keystore_mode\nFROM gv$encryption_wallet\nORDER BY con_id, inst_id;`,
          output: `INST_ID 1 | CON_ID 1 | FILE | /acfs_tde/FINCORE_P/wallet/tde/ | OPEN   | AUTOLOGIN | NONE\nINST_ID 2 | CON_ID 1 | FILE | /acfs_tde/FINCORE_P/wallet/tde/ | CLOSED | UNKNOWN   | NONE\nINST_ID 1 | CON_ID 3 | FILE | /acfs_tde/FINCORE_P/wallet/tde/ | OPEN   | AUTOLOGIN | UNITED\nINST_ID 2 | CON_ID 3 | FILE | /acfs_tde/FINCORE_P/wallet/tde/ | CLOSED | UNKNOWN   | UNITED`
        },
        {
          title: "2. Inspect Auto-Login Wallet Binding via orapki",
          sql: `-- Run on exa1dbadm01:\n-- orapki wallet display -wallet /acfs_tde/FINCORE_P/wallet/tde`,
          output: `Auto Login enabled (LOCAL machine bound to exa1dbadm01!)`
        }
      ],
      quiz: {
        prompt: "Why does the exact same shared ACFS cwallet.sso open every CON_ID on FINCORE1 while failing on FINCORE2?",
        options: [
          {
            id: "a",
            text: "The DBA ran CREATE LOCAL AUTO_LOGIN KEYSTORE on Node 1, cryptographically tying cwallet.sso to exa1dbadm01's host fingerprint so exa1dbadm02 cannot open it.",
            isCorrect: true,
            feedback: "Exactly! Shared ASM/ACFS wallets in RAC require standard cluster-portable AUTO_LOGIN (omitting LOCAL). LOCAL binds cwallet.sso strictly to the host where it was generated."
          },
          {
            id: "b",
            text: "PDBs in United Mode can only be opened on RAC instance 1.",
            isCorrect: false,
            feedback: "Incorrect: Standard AUTO_LOGIN works concurrently across all RAC instances and all CON_IDs."
          },
          {
            id: "c",
            text: "ACFS mounts are read-only on FINCORE2.",
            isCorrect: false,
            feedback: "Incorrect: ACFS provides cluster-wide read-write POSIX semantics."
          },
          {
            id: "d",
            text: "WALLET_ROOT was set with trailing /tde on both nodes.",
            isCorrect: false,
            feedback: "Incorrect: Notice WRL_PARAMETER resolves cleanly to /acfs_tde/FINCORE_P/wallet/tde/ and INST_ID 1 opened normally."
          }
        ]
      },
      recoverySteps: [
        {
          step: "1. Back Up Existing Keystore Directory",
          detail: "Preserve current ewallet.p12 and old cwallet.sso before replacing cwallet.sso.",
          code: `cp -p /acfs_tde/FINCORE_P/wallet/tde/* /u01/app/oracle/admin/FINCORE_P/tde_backups/`
        },
        {
          step: "2. Remove Host-Bound cwallet.sso & Recreate Standard Auto-Login in CDB$ROOT",
          detail: "Delete the local cwallet.sso and issue CREATE AUTO_LOGIN KEYSTORE (strictly omitting LOCAL).",
          code: `rm -f /acfs_tde/FINCORE_P/wallet/tde/cwallet.sso\n\n-- In SQL*Plus on FINCORE1 (CDB$ROOT):\nALTER SESSION SET CONTAINER = CDB$ROOT;\nADMINISTER KEY MANAGEMENT CREATE AUTO_LOGIN KEYSTORE\n  FROM KEYSTORE '/acfs_tde/FINCORE_P/wallet/tde'\n  IDENTIFIED BY "Str0ng_Swiss_TDE_Pwd#2026";`
        },
        {
          step: "3. Rolling Bounce Node 2 & Confirm Cluster-Wide Parity",
          detail: "Restart FINCORE2 via srvctl and verify GV$ENCRYPTION_WALLET reports OPEN across every INST_ID and CON_ID.",
          code: `srvctl stop instance -db FINCORE_P -instance FINCORE2\nsrvctl start instance -db FINCORE_P -instance FINCORE2`
        }
      ]
    },
    {
      id: "LAB-06",
      errorCode: "ORA-28407 / OKV",
      severity: "SEV-1 Pager",
      title: "OKV PKCS#11 Load Error on Node 2 & Standby OKV Read-Only Rekey Failure",
      layer: "OKV PKCS#11 Client (exa1dbadm02) & OKV HA Pair",
      symptoms: [
        "FINCORE2 fails to open OKV keystore across all CON_IDs with ORA-28407 after OS work on exa1dbadm02.",
        "Separately, during a Primary OKV maintenance window, an automated SET KEY ... CONTAINER = ALL job fails against Read-Only Standby OKV."
      ],
      alertLogSnippet: `Node 2: ORA-28407: Hardware Security Module failed with PKCS#11 error\nHSM library /opt/oracle/extapi/64/hsm/oracle/1.0.0/liborapkcs.so load failed (world-writable directory/file)\n\nOKV Standby Log: Read-Only OKV Standby rejected SET KEY write operation`,
      diagnosticQueries: [
        {
          title: "1. Check GV$ENCRYPTION_WALLET Across Cluster & CON_IDs",
          sql: `SELECT inst_id, con_id, wrl_type, status, wallet_type, keystore_mode\nFROM gv$encryption_wallet\nORDER BY con_id, inst_id;`,
          output: `INST_ID 1 | CON_ID 1 | OKV | OPEN   | OKV     | NONE\nINST_ID 2 | CON_ID 1 | OKV | CLOSED | UNKNOWN | NONE\nINST_ID 1 | CON_ID 3 | OKV | OPEN   | OKV     | UNITED\nINST_ID 2 | CON_ID 3 | OKV | CLOSED | UNKNOWN | UNITED`
        },
        {
          title: "2. Inspect Node 2 PKCS#11 Library & OKV Connectivity",
          sql: `-- Run on exa1dbadm02:\n-- ls -la /opt/oracle/extapi/64/hsm/oracle/1.0.0/\n-- $WALLET_ROOT/okv/bin/okvutil list -g FINCORE_TDE_WALLET -v 2`,
          output: `-rwxrwxrwx 1 oracle oinstall 2189440 liborapkcs.so (chmod 777 applied!)\nokvutil connected to standby OKV 10.20.2.50:5696 (READ-ONLY mode)`
        }
      ],
      quiz: {
        prompt: "What caused Node 2's ORA-28407 across all CON_IDs, and why did Standby OKV reject SET KEY ... CONTAINER = ALL?",
        options: [
          {
            id: "a",
            text: "Oracle refuses to load world-writable (777) PKCS#11 libraries (/opt/oracle/extapi/.../liborapkcs.so) for security; meanwhile Standby OKV intentionally runs Read-Only to prevent split-brain, serving reads/opens while blocking SET KEY writes.",
            isCorrect: true,
            feedback: "Spot on! Never run chmod 777 on /opt/oracle/extapi or liborapkcs.so (must be root:oinstall 755). And Standby OKV accepts reads/opens seamlessly while blocking key writes until Primary OKV recovers or Standby OKV is promoted."
          },
          {
            id: "b",
            text: "liborapkcs.so must be renamed to liborapkcs11.so and placed in $ORACLE_HOME/lib.",
            isCorrect: false,
            feedback: "Incorrect: root.sh installs liborapkcs.so into /opt/oracle/extapi/64/hsm/oracle/1.0.0/."
          },
          {
            id: "c",
            text: "OKV cannot manage multiple PDBs concurrently in a RAC CDB.",
            isCorrect: false,
            feedback: "Incorrect: OKV natively manages CDB$ROOT and hundreds of PDBs across RAC clusters."
          },
          {
            id: "d",
            text: "Port 5696 is read-only and key writes use port 1521.",
            isCorrect: false,
            feedback: "Incorrect: OKV uses TLS port 5696 for all KMIP operations; write rejection is strictly Standby OKV's Read-Only state."
          }
        ]
      },
      recoverySteps: [
        {
          step: "1. Restore Strict Ownership & 755 Permissions on Node 2 PKCS#11 Library",
          detail: "Fix /opt/oracle/extapi ownership to root:oinstall 755 (or re-run $WALLET_ROOT/okv/bin/root.sh as root).",
          code: `chown -R root:oinstall /opt/oracle/extapi\nchmod 755 /opt/oracle/extapi /opt/oracle/extapi/64 /opt/oracle/extapi/64/hsm /opt/oracle/extapi/64/hsm/oracle /opt/oracle/extapi/64/hsm/oracle/1.0.0\nchmod 755 /opt/oracle/extapi/64/hsm/oracle/1.0.0/liborapkcs.so`
        },
        {
          step: "2. Open OKV Keystore Across All Containers on Node 2 (or Bounce Rolling)",
          detail: "Test okvutil list -v 2, then open keystore with CONTAINER = ALL on Node 2 (or bounce FINCORE2 if using tde_seps).",
          code: `-- On FINCORE2 CDB$ROOT:\nALTER SESSION SET CONTAINER = CDB$ROOT;\nADMINISTER KEY MANAGEMENT SET KEYSTORE OPEN FORCE KEYSTORE IDENTIFIED BY "Okv_Endp0int_Pwd#2026" CONTAINER = ALL;`
        },
        {
          step: "3. Defer MEK Rotation Until Primary OKV Is Read-Write",
          detail: "Once Primary OKV recovers (or Standby OKV is promoted Read-Write), re-run SET KEY ... CONTAINER = ALL cleanly.",
          code: `ALTER SESSION SET CONTAINER = CDB$ROOT;\nALTER PLUGGABLE DATABASE ALL OPEN;\nADMINISTER KEY MANAGEMENT SET KEY FORCE KEYSTORE IDENTIFIED BY "Okv_Endp0int_Pwd#2026" WITH BACKUP CONTAINER = ALL;`
        }
      ]
    },
    {
      id: "LAB-07",
      errorCode: "DG-MRP0-ONLINE-ENC",
      severity: "SEV-1 Pager",
      title: "Standby MRP0 Crashes During PDB-Level Online Tablespace Encryption",
      layer: "Data Guard Physical Standby CDB (FINCORE_S)",
      symptoms: [
        "Primary ran ALTER SESSION SET CONTAINER = pdb_payments; ALTER TABLESPACE CORE_TXN_DATA ENCRYPTION ONLINE USING 'AES256' ENCRYPT;.",
        "Conversion succeeded on Primary, but Physical Standby MRP0 immediately aborted with ORA-01274 / UNNAMED datafile error."
      ],
      alertLogSnippet: `MRP0: Background Media Recovery terminated with error 1274\nORA-01274: cannot add data file that was originally created as '+DATA/FINCORE_P/.../core_txn_data.312.118923'\n(Standby +DATA usable space also critically low vs 32 GB shadow file!)`,
      diagnosticQueries: [
        {
          title: "1. Check STANDBY_FILE_MANAGEMENT, ASM Free Space & UNNAMED Datafiles",
          sql: `SHOW PARAMETER standby_file_management;\nSELECT name, free_mb, usable_file_mb FROM v$asm_diskgroup;\nSELECT con_id, file#, name, status FROM v$datafile WHERE name LIKE '%UNNAMED%';`,
          output: `standby_file_management = MANUAL\n+DATA | FREE_MB = 42000 | USABLE_FILE_MB = 14000 (while PDB_PAYMENTS largest datafile is 32 GB!)\nCON_ID 3 | FILE# 48 | .../dbs/UNNAMED00048 | SYSOFF`
        },
        {
          title: "2. Verify Standby Wallet State Across All CON_IDs",
          sql: `SELECT inst_id, con_id, wrl_type, status, wallet_type, keystore_mode\nFROM gv$encryption_wallet\nORDER BY con_id, inst_id;`,
          output: `INST_ID 1 | CON_ID 1 | OPEN | AUTOLOGIN | NONE\nINST_ID 1 | CON_ID 3 | OPEN | AUTOLOGIN | UNITED`
        }
      ],
      quiz: {
        prompt: "What dual-factor configuration gap broke Standby MRP0 during Primary's PDB online tablespace encryption?",
        options: [
          {
            id: "a",
            text: "Online encryption allocates a new encrypted shadow datafile via redo; Standby had STANDBY_FILE_MANAGEMENT=MANUAL (creating UNNAMED00048) AND lacked +DATA usable headroom >= the 32 GB largest datafile.",
            isCorrect: true,
            feedback: "Spot on! Online tablespace encryption inside any PDB creates new OMF shadow datafiles in redo—so Standby MUST have STANDBY_FILE_MANAGEMENT=AUTO and usable ASM headroom >= the largest single datafile in that PDB."
          },
          {
            id: "b",
            text: "ALTER TABLESPACE ... ENCRYPTION ONLINE is unsupported inside a PDB on Data Guard.",
            isCorrect: false,
            feedback: "Incorrect: PDB-level online encryption replicates cleanly via Data Guard when STANDBY_FILE_MANAGEMENT=AUTO and ASM capacity are met."
          },
          {
            id: "c",
            text: "Primary should have passed FILE_NAME_CONVERT inside PDB_PAYMENTS.",
            isCorrect: false,
            feedback: "Incorrect: On OMF/ASM, FILE_NAME_CONVERT throws ORA-28437."
          },
          {
            id: "d",
            text: "United Mode requires stopping MRP0 during every tablespace encryption.",
            isCorrect: false,
            feedback: "Incorrect: You only pause MRP0 during MEK rotations or new PDB key creation on file-based wallets—not for online tablespace encryption when the PDB MEK already exists on Standby."
          }
        ]
      },
      recoverySteps: [
        {
          step: "1. Reclaim / Expand Standby +DATA Capacity",
          detail: "Ensure Standby +DATA usable space comfortably exceeds the 32 GB shadow datafile.",
          code: `SELECT name, ROUND(usable_file_mb/1024, 2) AS usable_gb FROM v$asm_diskgroup;`
        },
        {
          step: "2. Re-Create UNNAMED00048 & Enforce STANDBY_FILE_MANAGEMENT=AUTO",
          detail: "Instantiate the Standby OMF datafile from CDB$ROOT and switch STANDBY_FILE_MANAGEMENT to AUTO across RAC.",
          code: `ALTER SESSION SET CONTAINER = CDB$ROOT;\nALTER SYSTEM SET STANDBY_FILE_MANAGEMENT = MANUAL;\nALTER DATABASE CREATE DATAFILE '/u01/app/oracle/product/19c/dbhome_1/dbs/UNNAMED00048' AS NEW;\nALTER SYSTEM SET STANDBY_FILE_MANAGEMENT = AUTO SCOPE = BOTH SID = '*';`
        },
        {
          step: "3. Resume MRP0 & Monitor Lag",
          detail: "Confirm Standby wallet stays OPEN across CON_ID=3 and start Redo Apply.",
          code: `dgmgrl / "EDIT DATABASE 'FINCORE_S' SET STATE='APPLY-ON';"`
        }
      ]
    },
    {
      id: "LAB-08",
      errorCode: "ORA-28437 / FINISH",
      severity: "SEV-2 Critical",
      title: "PDB Online Tablespace Encryption OMF Error & Crash Resume",
      layer: "Primary Exadata RAC (FINCORE_P · PDB_PAYMENTS)",
      symptoms: [
        "Initial online encryption script inside PDB_PAYMENTS failed with ORA-28437 due to FILE_NAME_CONVERT.",
        "DBA removed FILE_NAME_CONVERT and began encrypting an 8 TB tablespace, then an unplanned node reset interrupted it mid-flight.",
        "V$ENCRYPTED_TABLESPACES for CON_ID=3 now shows STATUS = ENCRYPTING."
      ],
      alertLogSnippet: `Initial run: ORA-28437: unexpected FILE_NAME_CONVERT clause with Oracle Managed Files\nAfter crash: PDB_PAYMENTS.CORE_TXN_DATA stuck in STATUS = ENCRYPTING.`,
      diagnosticQueries: [
        {
          title: "1. Inspect Encrypted Tablespace State Across Containers",
          sql: `SELECT c.con_id, c.name AS pdb_name, t.name AS ts_name, e.encryptedts, e.encryptionalg, e.status\nFROM v$containers c\nJOIN v$tablespace t ON c.con_id = t.con_id\nJOIN v$encrypted_tablespaces e ON t.con_id = e.con_id AND t.ts# = e.ts#\nORDER BY c.con_id;`,
          output: `CON_ID 3 | PDB_PAYMENTS | CORE_TXN_DATA | NO | AES256 | ENCRYPTING`
        },
        {
          title: "2. Verify PDB Wallet Status Across RAC Nodes",
          sql: `SELECT inst_id, con_id, wrl_type, status, wallet_type, keystore_mode\nFROM gv$encryption_wallet\nWHERE con_id IN (1, 3)\nORDER BY con_id, inst_id;`,
          output: `INST_ID 1 | CON_ID 1 | FILE | OPEN | AUTOLOGIN | NONE\nINST_ID 2 | CON_ID 1 | FILE | OPEN | AUTOLOGIN | NONE\nINST_ID 1 | CON_ID 3 | FILE | OPEN | AUTOLOGIN | UNITED\nINST_ID 2 | CON_ID 3 | FILE | OPEN | AUTOLOGIN | UNITED`
        }
      ],
      quiz: {
        prompt: "How do you safely complete CORE_TXN_DATA online encryption inside PDB_PAYMENTS after the crash?",
        options: [
          {
            id: "a",
            text: "Switch into PDB_PAYMENTS (ALTER SESSION SET CONTAINER = pdb_payments;), verify the keystore is OPEN, and run ALTER TABLESPACE CORE_TXN_DATA ENCRYPTION ONLINE FINISH ENCRYPT;.",
            isCorrect: true,
            feedback: "Correct! Oracle persists datafile conversion checkpoints inside the PDB—switching into PDB_PAYMENTS and issuing ENCRYPTION ONLINE FINISH ENCRYPT cleanly finishes the remaining datafiles online."
          },
          {
            id: "b",
            text: "Run ALTER TABLESPACE CORE_TXN_DATA ENCRYPTION ONLINE FINISH ENCRYPT; from CDB$ROOT.",
            isCorrect: false,
            feedback: "Incorrect: CORE_TXN_DATA exists inside PDB_PAYMENTS, not CDB$ROOT—you must switch container first."
          },
          {
            id: "c",
            text: "Manually delete half-created OMF shadow files in asmcmd and re-run ENCRYPT.",
            isCorrect: false,
            feedback: "Catastrophic! Deleting shadow datafiles causes immediate datafile corruption."
          },
          {
            id: "d",
            text: "Take the PDB offline and restore from RMAN.",
            isCorrect: false,
            feedback: "Incorrect and causes unnecessary outage."
          }
        ]
      },
      recoverySteps: [
        {
          step: "1. Confirm Wallet OPEN & Sufficient ASM Space",
          detail: "Verify GV$ENCRYPTION_WALLET is OPEN across CON_ID 3 and +DATA usable space exceeds largest datafile.",
          code: `SELECT inst_id, con_id, status, wallet_type, keystore_mode FROM gv$encryption_wallet ORDER BY con_id, inst_id;\nSELECT name, ROUND(usable_file_mb/1024, 2) AS usable_gb FROM v$asm_diskgroup;`
        },
        {
          step: "2. Switch Into PDB_PAYMENTS & Execute FINISH",
          detail: "Explicitly set container to PDB_PAYMENTS before running ENCRYPTION ONLINE FINISH ENCRYPT (without FILE_NAME_CONVERT).",
          code: `ALTER SESSION SET CONTAINER = pdb_payments;\nALTER TABLESPACE CORE_TXN_DATA ENCRYPTION ONLINE FINISH ENCRYPT;`
        },
        {
          step: "3. Monitor Completion to STATUS = NORMAL",
          detail: "Confirm ENCRYPTEDTS = YES and STATUS = NORMAL for CON_ID 3.",
          code: `SELECT c.con_id, c.name, t.name, e.encryptedts, e.encryptionalg, e.status\nFROM v$containers c JOIN v$tablespace t ON c.con_id=t.con_id JOIN v$encrypted_tablespaces e ON t.con_id=e.con_id AND t.ts#=e.ts#\nWHERE c.con_id = 3;`
        }
      ]
    }
  ],

  flashcards: [
    {
      id: "FC-01",
      topic: "Multitenant Syntax",
      front: "When connected to CDB$ROOT, what happens if you omit CONTAINER = ALL on ADMINISTER KEY MANAGEMENT SET KEYSTORE OPEN or SET KEY?",
      back: "It defaults to CONTAINER = CURRENT—meaning ONLY CDB$ROOT (CON_ID=1) opens or rotates! Every PDB stays CLOSED, OPEN_NO_MASTER_KEY, or stuck on an expired MEK.",
      commandHint: "ALTER SESSION SET CONTAINER = CDB$ROOT; ADMINISTER KEY MANAGEMENT SET KEY ... WITH BACKUP CONTAINER = ALL;"
    },
    {
      id: "FC-02",
      topic: "United vs Isolated",
      front: "What do the three KEYSTORE_MODE values in GV$ENCRYPTION_WALLET (NONE, UNITED, ISOLATED) represent?",
      back: "NONE appears on CDB$ROOT (CON_ID=1). UNITED means PDBs share CDB$ROOT's keystore ($WALLET_ROOT/tde or shared OKV wallet) while holding distinct per-PDB KEY_IDs. ISOLATED means a PDB overrides TDE_CONFIGURATION locally to use $WALLET_ROOT/<PDB_GUID>/tde.",
      commandHint: "SELECT inst_id, con_id, status, wallet_type, keystore_mode FROM gv$encryption_wallet ORDER BY con_id, inst_id;"
    },
    {
      id: "FC-03",
      topic: "Closed PDB Trap",
      front: "What happens if a user PDB is in MOUNTED (closed) state when you execute SET KEY ... CONTAINER = ALL?",
      back: "Oracle cannot update a closed PDB's dictionary (throwing ORA-46663 or skipping that PDB), leaving it in OPEN_NO_MASTER_KEY (if initial/post-reverse-migrate) or stuck on a stale MEK. Open all RW PDBs first!",
      commandHint: "ALTER PLUGGABLE DATABASE ALL OPEN; -- Before SET KEY ... CONTAINER = ALL"
    },
    {
      id: "FC-04",
      topic: "19c Parameters",
      front: "Is WALLET_ROOT static or dynamic, and what subdirectories does Oracle 19c resolve underneath it in Multitenant?",
      back: "Static in CDB$ROOT SPFILE (requires SCOPE=SPFILE SID='*' and RAC restart). Resolves $WALLET_ROOT/tde (United software wallet), $WALLET_ROOT/<PDB_GUID>/tde (Isolated PDB wallets), $WALLET_ROOT/okv, and $WALLET_ROOT/tde_seps.",
      commandHint: "ALTER SYSTEM SET WALLET_ROOT='/acfs_tde/FINCORE_P/wallet' SCOPE=SPFILE SID='*';"
    },
    {
      id: "FC-05",
      topic: "19c Parameters",
      front: "What values does TDE_CONFIGURATION accept, and what happens if you set it inside a PDB?",
      back: "Accepts KEYSTORE_CONFIGURATION = FILE, OKV, OKV|FILE, or FILE|OKV. Setting TDE_CONFIGURATION inside a specific PDB overrides CDB$ROOT inheritance and switches that PDB into Isolated Mode.",
      commandHint: "ALTER SYSTEM SET TDE_CONFIGURATION='KEYSTORE_CONFIGURATION=OKV|FILE' SCOPE=BOTH SID='*';"
    },
    {
      id: "FC-06",
      topic: "RAC Keystore",
      front: "Why is CREATE LOCAL AUTO_LOGIN KEYSTORE fatal on shared ASM or ACFS in a Multitenant RAC cluster?",
      back: "LOCAL cryptographically binds cwallet.sso to Node 1's host fingerprint. Node 2 fails to decrypt it across all CON_IDs with ORA-28353 / ORA-28365. Shared RAC requires standard CREATE AUTO_LOGIN KEYSTORE (omit LOCAL).",
      commandHint: "ALTER SESSION SET CONTAINER = CDB$ROOT; ADMINISTER KEY MANAGEMENT CREATE AUTO_LOGIN KEYSTORE FROM KEYSTORE IDENTIFIED BY \"pwd\";"
    },
    {
      id: "FC-07",
      topic: "RAC Diagnostics",
      front: "What is the exact mandatory diagnostic query to detect RAC node drift AND per-PDB keystore issues simultaneously?",
      back: "Query GV$ENCRYPTION_WALLET selecting INST_ID, CON_ID, STATUS, WALLET_TYPE, and KEYSTORE_MODE ordered by CON_ID, INST_ID—never rely on single-instance V$ENCRYPTION_WALLET.",
      commandHint: "SELECT inst_id, con_id, wrl_type, status, wallet_type, keystore_mode FROM gv$encryption_wallet ORDER BY con_id, inst_id;"
    },
    {
      id: "FC-08",
      topic: "PDB Unplug / Plug",
      front: "How do you transport TDE keys when unplugging an encrypted PDB from Source CDB and plugging into Target CDB (file-based wallets)?",
      back: "Inside Source PDB: EXPORT ENCRYPTION KEYS WITH SECRET ... TO '<file.p12>' FORCE KEYSTORE. After plugging into Target CDB (opens RESTRICTED with 'Wallet Key Needed'): switch into Target PDB and run IMPORT ENCRYPTION KEYS, then bounce PDB.",
      commandHint: "ALTER SESSION SET CONTAINER = pdb_wealth; ADMINISTER KEY MANAGEMENT EXPORT ENCRYPTION KEYS ..."
    },
    {
      id: "FC-09",
      topic: "PDB Unplug + OKV",
      front: "How does unplugging and plugging an encrypted PDB change when Source and Target CDBs share the SAME OKV Virtual Wallet?",
      back: "Target CDB can look up the plugged PDB's existing KEY_IDs directly inside the shared OKV Virtual Wallet—eliminating manual EXPORT/IMPORT ENCRYPTION KEYS file transfers.",
      commandHint: "Verify Target CDB endpoints hold Read/Modify privileges on the shared OKV virtual wallet."
    },
    {
      id: "FC-10",
      topic: "Remote PDB Cloning",
      front: "What clause is mandatory when cloning or relocating an encrypted PDB over a DB link, and what errors occur if missed?",
      back: "Supply KEYSTORE IDENTIFIED BY \"<target_pwd>\" (or KEYSTORE IDENTIFIED BY EXTERNAL STORE). Omitting it throws ORA-46697. If the source PDB lacks its own local key from an earlier clone, Oracle raises ORA-46659 (fix via source PDB SET KEY or INCLUDING SHARED KEYS).",
      commandHint: "CREATE PLUGGABLE DATABASE pdb_clone FROM pdb_src@link KEYSTORE IDENTIFIED BY \"Target_Pwd#2026\";"
    },
    {
      id: "FC-11",
      topic: "United <-> Isolated",
      front: "Which Oracle 19c (19.11+/19.14+) commands convert a PDB between United and Isolated keystore modes online?",
      back: "Run inside target PDB: FORCE ISOLATE KEYSTORE ... FROM ROOT KEYSTORE moves a PDB out to $WALLET_ROOT/<PDB_GUID>/tde; UNITE KEYSTORE ... WITH ROOT KEYSTORE consolidates an isolated PDB back into CDB$ROOT's United keystore.",
      commandHint: "ALTER SESSION SET CONTAINER = pdb_wealth; ADMINISTER KEY MANAGEMENT UNITE KEYSTORE ... WITH ROOT KEYSTORE ...;"
    },
    {
      id: "FC-12",
      topic: "Two-Tier Keys",
      front: "Why does SET KEY ... CONTAINER = ALL finish in ~1 second even on a 120 TB multi-PDB Exadata database?",
      back: "Each PDB stores tiny Tablespace/Column DEKs encrypted by its MEK inside datafile/dictionary headers. SET KEY generates a new MEK per open CON_ID and re-wraps only those small DEKs—never touching user data blocks.",
      commandHint: "Never purge historical MEKs if older RMAN backups or archived logs are still retained!"
    },
    {
      id: "FC-13",
      topic: "Data Guard Mechanics",
      front: "What does Primary write to redo during SET KEY or new PDB key activation, and what happens on file-based Standby if unprepared?",
      back: "Redo carries ONLY the key-change metadata marker (KEY_ID per CON_ID)—never MEK bytes. If file-based Standby lacks that KEY_ID in its ewallet.p12, Standby MRP0 crashes immediately with ORA-28374.",
      commandHint: "dgmgrl / \"EDIT DATABASE 'FINCORE_S' SET STATE='APPLY-OFF';\""
    },
    {
      id: "FC-14",
      topic: "Data Guard + New PDB",
      front: "How does Physical Standby MRP0 behave when you create or clone a new encrypted PDB on Primary?",
      back: "With OKV shared between Primary & Standby, Standby pulls the new PDB's KEY_ID automatically over port 5696. With file-based wallets, Standby hits ORA-28374 unless you pause MRP0 (or use STANDBYS=NONE) and sync/merge the updated Primary keystore before applying PDB redo.",
      commandHint: "Note: Remote DB-link clones require STANDBYS=NONE + RMAN RESTORE FROM SERVICE (or STANDBY_PDB_SOURCE_FILE_DBLINK)."
    },
    {
      id: "FC-15",
      topic: "Data Guard Recovery",
      front: "Which command safely combines missing Primary CDB/PDB keys into an existing Standby wallet without risky file overwrite?",
      back: "Run in Standby CDB$ROOT: ADMINISTER KEY MANAGEMENT MERGE KEYSTORE '<pri_stage_dir>' IDENTIFIED BY \"<pwd>\" INTO EXISTING KEYSTORE '<sby_tde_dir>' IDENTIFIED BY \"<pwd>\" WITH BACKUP.",
      commandHint: "Refresh Standby cwallet.sso (omit LOCAL) and verify V$ENCRYPTION_KEYS by CON_ID before APPLY-ON."
    },
    {
      id: "FC-16",
      topic: "Error Codes",
      front: "Differentiate ORA-28365, ORA-28353, ORA-28374, ORA-28407, ORA-46697, and ORA-46663.",
      back: "ORA-28365: Wallet CLOSED. ORA-28353: Failed to open wallet (path/password/LOCAL lock). ORA-28374: Specific KEY_ID missing (DG rekey/unplugged PDB). ORA-28407: OKV/PKCS#11 error. ORA-46697: Missing KEYSTORE IDENTIFIED BY on PDB clone. ORA-46663: Closed/skipped PDB during REKEY CONTAINER=ALL.",
      commandHint: "Diagnose via GV$ENCRYPTION_WALLET ORDER BY CON_ID, INST_ID + PDB_PLUG_IN_VIOLATIONS."
    },
    {
      id: "FC-17",
      topic: "OKV Architecture",
      front: "What is the exact filename and OS path of OKV's PKCS#11 library installed by root.sh, and what breaks it?",
      back: "/opt/oracle/extapi/64/hsm/oracle/1.0.0/liborapkcs.so (not liborapkcs11.so). Must be owned by root:oinstall with 755/644 permissions—chmod 777 or skipping root.sh on Node 2 triggers ORA-28407.",
      commandHint: "ls -la /opt/oracle/extapi/64/hsm/oracle/1.0.0/liborapkcs.so"
    },
    {
      id: "FC-18",
      topic: "OKV Migration",
      front: "Walk through migrating a United Mode CDB + all open PDBs from ASM/ACFS to OKV cleanly.",
      back: "Install per-node okvclient.jar + root.sh under POSIX $WALLET_ROOT/okv, upload ewallet.p12 via okvutil upload, open all RW PDBs, set TDE_CONFIGURATION='KEYSTORE_CONFIGURATION=OKV|FILE', run SET KEYSTORE OPEN FORCE KEYSTORE ... CONTAINER=ALL and SET KEY FORCE KEYSTORE ... CONTAINER=ALL, verify Standby, then switch to OKV.",
      commandHint: "okvutil upload -l .../tde -t WALLET -g FINCORE_TDE_WALLET -v 2"
    },
    {
      id: "FC-19",
      topic: "OKV Auto-Open",
      front: "How do you enable unattended RAC CDB restarts under OKV without keeping MEKs in ewallet.p12 on disk?",
      back: "Store ONLY OKV_PASSWORD in a node-local SEPS wallet ($WALLET_ROOT/tde_seps) on each RAC node via ADD SECRET ... FOR CLIENT 'OKV_PASSWORD' TO LOCAL AUTO_LOGIN KEYSTORE '.../tde_seps', keep OKV|FILE, and open via IDENTIFIED BY EXTERNAL STORE CONTAINER = ALL.",
      commandHint: "Disabling the endpoint in OKV Console still revokes DB access immediately!"
    },
    {
      id: "FC-20",
      topic: "OKV HA & Network",
      front: "What TCP port does OKV use, and how do Standby OKV nodes handle CDB queries vs. SET KEY ... CONTAINER = ALL?",
      back: "KMIP/TLS Port 5696. Standby OKV runs Read-Only to prevent split-brain: existing CDB/PDB opens and reads fail over seamlessly via okvclient.ora, while SET KEY writes are rejected until Primary OKV recovers or Standby OKV is promoted.",
      commandHint: "Check $WALLET_ROOT/okv/conf/okvclient.ora for SERVER list & PKCS11_PERSISTENT_CACHE_TIMEOUT"
    },
    {
      id: "FC-21",
      topic: "OKV Rollback",
      front: "What is the exact Multitenant syntax to reverse-migrate a CDB + all open PDBs from OKV back to FILE?",
      back: "Pause Standby MRP0, open ALL RW PDBs, set TDE_CONFIGURATION='KEYSTORE_CONFIGURATION=FILE|OKV', and run in CDB$ROOT: ADMINISTER KEY MANAGEMENT SET ENCRYPTION KEY IDENTIFIED BY \"<file_pwd>\" FORCE KEYSTORE REVERSE MIGRATE USING \"<okv_pwd>\" WITH BACKUP CONTAINER = ALL;.",
      commandHint: "Remember: any MOUNTED PDB skipped during REVERSE MIGRATE will hit OPEN_NO_MASTER_KEY!"
    },
    {
      id: "FC-22",
      topic: "PDB Online Encryption",
      front: "Where must ALTER TABLESPACE ... ENCRYPTION ONLINE execute in Multitenant, and what triggers ORA-28437?",
      back: "Execute strictly inside the owning PDB (ALTER SESSION SET CONTAINER = <pdb>;). Passing FILE_NAME_CONVERT when the PDB uses OMF/ASM (+DATA) triggers ORA-28437. Free ASM space must exceed the largest single datafile.",
      commandHint: "ALTER SESSION SET CONTAINER = pdb_payments; ALTER TABLESPACE CORE_TXN_DATA ENCRYPTION ONLINE USING 'AES256' ENCRYPT;"
    },
    {
      id: "FC-23",
      topic: "Online Encryption Resume",
      front: "How do you recover a PDB tablespace stuck in STATUS = ENCRYPTING after a crash?",
      back: "Verify GV$ENCRYPTION_WALLET is OPEN for that PDB's CON_ID, switch into the PDB (ALTER SESSION SET CONTAINER = <pdb>;), and run ALTER TABLESPACE <ts> ENCRYPTION ONLINE FINISH ENCRYPT;.",
      commandHint: "Query V$ENCRYPTED_TABLESPACES joined with V$CONTAINERS on CON_ID."
    },
    {
      id: "FC-24",
      topic: "Exadata Smart Scan",
      front: "What minimum COMPATIBLE setting enables Exadata Smart Scan TDE offloading, and which key is pushed to Storage Cells?",
      back: "COMPATIBLE >= 11.2.0.2 (19.0.0.0 in production). Compute nodes push ONLY the scoped Tablespace Encryption Key (NEVER the CDB or PDB MEK!) over RDS/RoCE; Storage Cells decrypt via Intel AES-NI before predicate filtering.",
      commandHint: "Check GV$SYSSTAT for 'cell physical IO bytes eligible for predicate offload'."
    },
    {
      id: "FC-25",
      topic: "Exadata HCC + TDE",
      front: "In Exadata, what is the order of operations between Hybrid Columnar Compression (HCC) and TDE?",
      back: "Write path: Compress FIRST -> Encrypt SECOND (plaintext -> HCC CU -> TDE AES-256). Smart Scan read path: Decrypt FIRST via AES-NI -> Decompress HCC columns -> Filter WHERE predicates in cell RAM.",
      commandHint: "Encrypting before compressing destroys HCC compression ratios completely."
    },
    {
      id: "FC-26",
      topic: "RMAN & PDB PITR",
      front: "Why should you avoid CONFIGURE ENCRYPTION FOR DATABASE ON over already-TDE PDBs, and what is required for PDB PITR?",
      back: "RMAN backs up TDE blocks already encrypted—turning on RMAN encryption wastes DB CPU on double encryption while STILL excluding ewallet.p12. For PDB PITR or DUPLICATE PLUGGABLE DATABASE, the auxiliary CDB keystore must contain every historical MEK for that PDB.",
      commandHint: "RMAN> SHOW ENCRYPTION FOR DATABASE;"
    },
    {
      id: "FC-27",
      topic: "Data Pump & PDBs",
      front: "Are Data Pump (expdp) dumpfiles exported from an encrypted PDB encrypted automatically?",
      back: "NO! Connect to the PDB service name; Data Pump writes plaintext .dmp files unless ENCRYPTION=ALL and ENCRYPTION_MODE (PASSWORD for portable Prod->UAT refreshes, TRANSPARENT, or DUAL) are explicitly specified.",
      commandHint: "expdp system@pdb_payments_svc ... ENCRYPTION=ALL ENCRYPTION_MODE=PASSWORD ENCRYPTION_PASSWORD=\"...\""
    },
    {
      id: "FC-28",
      topic: "Compliance & Governance",
      front: "Which privilege isolates CDB/PDB keystore administration, and which parameter enforces encryption on all newly created PDB tablespaces?",
      back: "SYSKM (granted via CONTAINER = ALL to common custodian C##TDE_CUSTODIAN in United Mode) isolates keystore management from data access, while ENCRYPT_NEW_TABLESPACES = ALWAYS forces encryption on new permanent tablespaces.",
      commandHint: "Specify USING 'AES256' explicitly—otherwise Oracle defaults to AES128!"
    }
  ],

  cheatSheet: [
    {
      group: "1. Multitenant Diagnostic Queries (All CON_IDs & RAC Nodes)",
      items: [
        {
          label: "Confirm CDB=YES & Inspect All PDB Open States",
          command: `ALTER SESSION SET CONTAINER = CDB$ROOT;\nSELECT dbid, name, db_unique_name, cdb, database_role, open_mode FROM v$database;\nSELECT con_id, name, open_mode, restricted FROM v$pdbs ORDER BY con_id;`,
          note: "Verify every target RW PDB is OPEN READ WRITE before running CONTAINER = ALL key rotations."
        },
        {
          label: "Cluster-Wide & Per-CON_ID Keystore Audit (Mandatory Query)",
          command: `SELECT inst_id, con_id, wrl_type, wrl_parameter, status, wallet_type, keystore_mode\nFROM gv$encryption_wallet\nORDER BY con_id, inst_id;`,
          note: "Always use GV$ ordered by CON_ID, INST_ID; catches both RAC node drift and single-PDB OPEN_NO_MASTER_KEY."
        },
        {
          label: "Active & Historical MEKs per Container (CON_ID)",
          command: `SELECT con_id, key_id, tag, creation_time, activation_time, origin, backed_up\nFROM v$encryption_keys\nORDER BY con_id, activation_time DESC;`,
          note: "Compare Primary vs Standby KEY_IDs per CON_ID before switchover or after PDB creation/rekey."
        },
        {
          label: "Encrypted Tablespaces & Plug-In Violations Across PDBs",
          command: `SELECT c.con_id, c.name AS pdb_name, t.name AS ts_name, e.encryptedts, e.encryptionalg, e.status\nFROM v$containers c\nJOIN v$tablespace t ON c.con_id = t.con_id\nJOIN v$encrypted_tablespaces e ON t.con_id = e.con_id AND t.ts# = e.ts#\nORDER BY c.con_id, t.name;\n\nSELECT name, type, status, message, action FROM pdb_plug_in_violations WHERE status <> 'RESOLVED';`,
          note: "Pending 'Wallet Key Needed' violations indicate missing IMPORT ENCRYPTION KEYS inside a plugged PDB."
        }
      ]
    },
    {
      group: "2. 19c United Mode Parameters & Software Keystore (CDB$ROOT)",
      items: [
        {
          label: "Configure WALLET_ROOT (Static) & TDE_CONFIGURATION (Dynamic)",
          command: `ALTER SESSION SET CONTAINER = CDB$ROOT;\nALTER SYSTEM SET WALLET_ROOT = '/acfs_tde/FINCORE_P/wallet' SCOPE = SPFILE SID = '*';\n-- Restart via srvctl, then in CDB$ROOT:\nALTER SYSTEM SET TDE_CONFIGURATION = 'KEYSTORE_CONFIGURATION=FILE' SCOPE = BOTH SID = '*';\nALTER SYSTEM SET ENCRYPT_NEW_TABLESPACES = ALWAYS SCOPE = BOTH SID = '*';`,
          note: "Omit trailing /tde from WALLET_ROOT; CDB$ROOT setting establishes United Mode for all PDBs."
        },
        {
          label: "Create Keystore, Open & Set MEK Across All Containers",
          command: `ALTER SESSION SET CONTAINER = CDB$ROOT;\nALTER PLUGGABLE DATABASE ALL OPEN;\nADMINISTER KEY MANAGEMENT CREATE KEYSTORE IDENTIFIED BY "Pwd#2026";\nADMINISTER KEY MANAGEMENT SET KEYSTORE OPEN IDENTIFIED BY "Pwd#2026" CONTAINER = ALL;\nADMINISTER KEY MANAGEMENT SET KEY IDENTIFIED BY "Pwd#2026" WITH BACKUP USING 'init_cdb' CONTAINER = ALL;`,
          note: "Strictly include CONTAINER = ALL on OPEN and SET KEY—omitting defaults to CURRENT (CDB$ROOT only!)."
        },
        {
          label: "Standard Cluster-Portable Auto-Login & Off-Cluster Backup",
          command: `ALTER SESSION SET CONTAINER = CDB$ROOT;\nADMINISTER KEY MANAGEMENT CREATE AUTO_LOGIN KEYSTORE FROM KEYSTORE IDENTIFIED BY "Pwd#2026";\nADMINISTER KEY MANAGEMENT BACKUP KEYSTORE USING 'baseline' FORCE KEYSTORE IDENTIFIED BY "Pwd#2026" TO '/u01/app/oracle/admin/FINCORE_P/tde_backups';`,
          note: "NEVER add LOCAL on shared ASM/ACFS RAC storage."
        }
      ]
    },
    {
      group: "3. PDB Lifecycle: Unplug/Plug, Clone & Isolate/Unite",
      items: [
        {
          label: "Unplug / Plug TDE PDB (EXPORT & IMPORT Inside PDB)",
          command: `-- On Source PDB before unplug:\nALTER SESSION SET CONTAINER = pdb_wealth;\nADMINISTER KEY MANAGEMENT EXPORT ENCRYPTION KEYS WITH SECRET "Exp#2026" TO '/tmp/pdb_wealth_keys.p12' FORCE KEYSTORE IDENTIFIED BY "Src_Pwd#2026";\n\n-- On Target PDB after CREATE PLUGGABLE DATABASE ... USING:\nALTER SESSION SET CONTAINER = pdb_wealth;\nADMINISTER KEY MANAGEMENT IMPORT ENCRYPTION KEYS WITH SECRET "Exp#2026" FROM '/tmp/pdb_wealth_keys.p12' FORCE KEYSTORE IDENTIFIED BY "Tgt_Pwd#2026" WITH BACKUP;`,
          note: "Bounce Target PDB after IMPORT to clear RESTRICTED mode; skipped only if sharing the exact same OKV Virtual Wallet."
        },
        {
          label: "Remote DB-Link Clone, Refreshable PDB & Relocate",
          command: `ALTER SESSION SET CONTAINER = CDB$ROOT;\nCREATE PLUGGABLE DATABASE pdb_clone\n  FROM pdb_payments@fincore_src_link\n  KEYSTORE IDENTIFIED BY "Target_Pwd#2026";\n-- (Use KEYSTORE IDENTIFIED BY EXTERNAL STORE for OKV/tde_seps; add INCLUDING SHARED KEYS if needed)`,
          note: "Omitting KEYSTORE IDENTIFIED BY triggers ORA-46697; un-rekeyed cloned sources trigger ORA-46659."
        },
        {
          label: "Convert Between United & Isolated Modes (19.11+/19.14+)",
          command: `ALTER SESSION SET CONTAINER = pdb_wealth;\n-- Isolate PDB out to $WALLET_ROOT/<PDB_GUID>/tde:\nADMINISTER KEY MANAGEMENT FORCE ISOLATE KEYSTORE IDENTIFIED BY "Iso_Pwd#2026" FROM ROOT KEYSTORE FORCE KEYSTORE IDENTIFIED BY "Root_Pwd#2026" WITH BACKUP;\n-- Consolidate back to United Mode:\nADMINISTER KEY MANAGEMENT UNITE KEYSTORE IDENTIFIED BY "Iso_Pwd#2026" WITH ROOT KEYSTORE FORCE KEYSTORE IDENTIFIED BY "Root_Pwd#2026" WITH BACKUP;`,
          note: "Verify KEYSTORE_MODE flips between ISOLATED and UNITED in GV$ENCRYPTION_WALLET."
        }
      ]
    },
    {
      group: "4. Data Guard CDB/PDB Sync & Merge Recovery",
      items: [
        {
          label: "Zero-Risk CDB/PDB File-Wallet Rekey (DGMGRL)",
          command: `dgmgrl / "EDIT DATABASE 'FINCORE_S' SET STATE='APPLY-OFF';"\n-- On Primary CDB$ROOT (with ALL RW PDBs OPEN):\n-- ADMINISTER KEY MANAGEMENT SET KEY FORCE KEYSTORE IDENTIFIED BY "Pwd#2026" WITH BACKUP CONTAINER = ALL;\n-- Copy ewallet.p12 & cwallet.sso to Standby (or MERGE), verify Standby V$ENCRYPTION_KEYS by CON_ID, then:\ndgmgrl / "EDIT DATABASE 'FINCORE_S' SET STATE='APPLY-ON';"`,
          note: "Also pause MRP0 before creating/keying new PDBs on file-based Data Guard to prevent ORA-28374."
        },
        {
          label: "Non-Destructive Merge Into Standby Keystore (CDB$ROOT)",
          command: `ALTER SESSION SET CONTAINER = CDB$ROOT;\nADMINISTER KEY MANAGEMENT MERGE KEYSTORE '/tmp/pri_stage'\n  IDENTIFIED BY "Pri_Pwd#2026"\n  INTO EXISTING KEYSTORE '/acfs_tde/FINCORE_S/wallet/tde'\n  IDENTIFIED BY "Sby_Pwd#2026"\n  WITH BACKUP USING 'merge_recovery';`,
          note: "Follow with CREATE AUTO_LOGIN KEYSTORE (omit LOCAL) and Standby instance reload if cached."
        }
      ]
    },
    {
      group: "5. OKV Migration (CONTAINER = ALL) & PDB Online Encryption",
      items: [
        {
          label: "Upload Wallet & Migrate CDB + All PDBs (OKV|FILE -> OKV)",
          command: `okvutil upload -l /u01/app/oracle/admin/FINCORE_P/wallet/tde -t WALLET -g FINCORE_TDE_WALLET -v 2\n\nALTER SESSION SET CONTAINER = CDB$ROOT;\nALTER PLUGGABLE DATABASE ALL OPEN;\nALTER SYSTEM SET TDE_CONFIGURATION = 'KEYSTORE_CONFIGURATION=OKV|FILE' SCOPE = BOTH SID = '*';\nADMINISTER KEY MANAGEMENT SET KEYSTORE OPEN FORCE KEYSTORE IDENTIFIED BY "Okv_Pwd#2026" CONTAINER = ALL;\nADMINISTER KEY MANAGEMENT SET KEY FORCE KEYSTORE IDENTIFIED BY "Okv_Pwd#2026" WITH BACKUP CONTAINER = ALL;\nALTER SYSTEM SET TDE_CONFIGURATION = 'KEYSTORE_CONFIGURATION=OKV' SCOPE = BOTH SID = '*';`,
          note: "For unattended RAC restarts, retain OKV|FILE and add OKV_PASSWORD secret into node-local $WALLET_ROOT/tde_seps."
        },
        {
          label: "Reverse Migration Rollback (FILE|OKV -> FILE)",
          command: `ALTER SESSION SET CONTAINER = CDB$ROOT;\nALTER PLUGGABLE DATABASE ALL OPEN;\nALTER SYSTEM SET TDE_CONFIGURATION = 'KEYSTORE_CONFIGURATION=FILE|OKV' SCOPE = BOTH SID = '*';\nADMINISTER KEY MANAGEMENT SET ENCRYPTION KEY IDENTIFIED BY "File_Pwd#2026" FORCE KEYSTORE REVERSE MIGRATE USING "Okv_Pwd#2026" WITH BACKUP CONTAINER = ALL;`,
          note: "Pause Standby MRP0 first and confirm zero PDBs are MOUNTED before reverse migrating!"
        },
        {
          label: "Online Tablespace Encryption Inside Target PDB",
          command: `ALTER SESSION SET CONTAINER = pdb_payments;\nALTER TABLESPACE CORE_TXN_DATA ENCRYPTION ONLINE USING 'AES256' ENCRYPT;\n-- Crash resume:\nALTER TABLESPACE CORE_TXN_DATA ENCRYPTION ONLINE FINISH ENCRYPT;`,
          note: "Always set container to the PDB first; omit FILE_NAME_CONVERT on OMF/ASM (otherwise ORA-28437)."
        }
      ]
    }
  ],

  runbooks: [
    {
      id: "RB-01",
      path: "runbooks/01_rac_asm_acfs_tde_setup.md",
      title: "01 // Multitenant RAC ASM & ACFS Setup (United Mode)",
      scope: "19c CDB=YES WALLET_ROOT, TDE_CONFIGURATION, CONTAINER = ALL initialization, standard cwallet.sso, and GV$ENCRYPTION_WALLET CON_ID audit."
    },
    {
      id: "RB-02",
      path: "runbooks/02_dataguard_tde_operations.md",
      title: "02 // Multitenant Data Guard Sync & Rekey",
      scope: "CDB/PDB redo marker mechanics, CONTAINER = ALL rotation SOP, new PDB provisioning sync (STANDBYS=ALL/NONE), and ORA-28374 recovery."
    },
    {
      id: "RB-03",
      path: "runbooks/03_okv_integration_migration.md",
      title: "03 // OKV Integration, CDB Cutover & Rollback",
      scope: "4-node RAC endpoint enrollment, liborapkcs.so, okvutil upload, OKV|FILE -> OKV with CONTAINER = ALL, tde_seps auto-open, and reverse migration."
    },
    {
      id: "RB-04",
      path: "runbooks/04_exadata_online_encryption_internals.md",
      title: "04 // PDB Online Encryption & Smart Scan",
      scope: "PDB-level ENCRYPTION ONLINE AES256, OMF vs FILE_NAME_CONVERT, Smart Scan AES-NI cell offload, HCC compression order, RMAN PDB PITR & Data Pump."
    },
    {
      id: "RB-05",
      path: "runbooks/05_multitenant_pdb_lifecycle_tde.md",
      title: "05 // Multitenant PDB Lifecycle & Wallet Modes",
      scope: "Unplug/Plug EXPORT & IMPORT ENCRYPTION KEYS vs shared OKV, Remote DB-link cloning (KEYSTORE IDENTIFIED BY), PDB Relocate, and Isolate/Unite consolidation."
    }
  ]
};
