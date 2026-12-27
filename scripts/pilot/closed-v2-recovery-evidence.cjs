'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { isDeepStrictEqual } = require('node:util');

const REPO = 'vdsenasesoria-svg/vdsen-ecosistema';
const BRANCH = 'codex/client-app-next';
const RUN_ID = /^[1-9][0-9]*$/;

const PROTECTED_RECOVERY_BASELINES = Object.freeze([
  Object.freeze({
    runId: '47605468065',
    stageRunId: '47604511294',
    runtimeSha: 'b23811aaba38df6505010ddcd54ddb9bf729a9d5',
    packageTree: 'a5f2c52b5692a59a0b7db9bd871a455679a44559',
    verifiedExportFiles: 1150,
    deployment: 'dpl_9g4czYfWT4rkgswTuheXKNkDuzhv',
    previousDeployment: 'dpl_65fvhavKWae5aEhjRkSmZa8ciapK',
    operationId: 'v2-closed-stage-ec8f7aa8701c49929c670ed9d27c66b1',
    seal: '96fc0d561932e22910278d3c3000812c23a0bbe3ee82a50f30799b5096e79c19',
    readerVersion: 0,
    expectedLivePids: 803,
    expectedHistoricalPids: 803,
    stageArtifact: Object.freeze({ id: '15968064240', digest: 'sha256:60cc9654282043211f7953ef30449be4980ad54ad63190c3775883a3aa6a9cff' }),
    reportArtifact: Object.freeze({ id: '15968574772', digest: 'sha256:c847701011bea8a64bdeda33019343564efe7c47de0a32bacc6a576fa0cf6088' }),
    claimArtifact: Object.freeze({ id: '15968796840', digest: 'sha256:e17922cde7e23b9da91302c5fc9504f3e0a6a5b1f1326113f6c87110a44db719' }),
  }),
  Object.freeze({
    runId: '47971144005',
    stageRunId: '47970047978',
    runtimeSha: '25ca6c0bc317f8d4287d0f2dce5b58eab9661a22',
    packageTree: '1160ce17cc105588cf2ce83086876ccc894daa36',
    verifiedExportFiles: 1159,
    deployment: 'dpl_6hZrtrN6dc7L3sgHieonKEgBdoMw',
    previousDeployment: 'dpl_9g4czYfWT4rkgswTuheXKNkDuzhv',
    operationId: 'v2-closed-stage-575816ba6d466da420d16d14240d6f44',
    seal: '7b9d4515989958f2a24fa00e004904b3ebf7bf0030a8c9c0c3d68117da6f281d',
    readerVersion: 1,
    expectedLivePids: 790,
    expectedHistoricalPids: 803,
    stageArtifact: Object.freeze({ id: '16126663491', digest: 'sha256:e4900843eaacbf50ef2ae46293a7dae7286892d402525a88cfd8bdcafde6ae71' }),
    reportArtifact: Object.freeze({ id: '16126384987', digest: 'sha256:7f1036af6c1a6fd3f7eb5b75a55e0b552ebb022c44831229f671826248eecd43' }),
    claimArtifact: Object.freeze({ id: '16127074160', digest: 'sha256:36aafbe185f0615bf9ec83df3dea35f906f3e7b3fe5431576a37eb0603530f80' }),
  }),
  Object.freeze({
    runId: '48090852871',
    stageRunId: '48084079112',
    runtimeSha: 'ed43628d1f928771f246c749a267d23b8bab0d95',
    packageTree: '40d4bf35b0672a70e240074ecd60f89389ea0db7',
    verifiedExportFiles: 1161,
    deployment: 'dpl_7DSPzuzx65chanyNY4XGYp8SVPgr',
    previousDeployment: 'dpl_6hZrtrN6dc7L3sgHieonKEgBdoMw',
    operationId: 'v2-closed-stage-ed43628-20261208-01',
    seal: '63b808d4f437dc6b3be53a629d17e7f2c4d6317ccf6d6d65c969364a3d7dbf3d',
    readerVersion: 1,
    expectedLivePids: 790,
    expectedHistoricalPids: 803,
    stageArtifact: Object.freeze({ id: '16177662736', digest: 'sha256:b62e2e7f42ccfb205d2475404f47e211d365d02407915fad738cd653f44ace94' }),
    reportArtifact: Object.freeze({ id: '16182310036', digest: 'sha256:5ce81aabaf230be58884e463bb97494b23ab6d5bcc30c7ae9d8de2bac125e287' }),
    claimArtifact: Object.freeze({ id: '16179919393', digest: 'sha256:e6cac6f0ef50154c2502bdeca40e92f94741b97673eab637be5db3af452fd652' }),
  }),
  Object.freeze({
    runId: '48164575326',
    stageRunId: '48145971601',
    runtimeSha: '065237f30f7697c6e2eda3420f1e1d05eb05ecef',
    packageTree: '179cc995981ad8c144deb69d6e414b2ef637cf7c',
    verifiedExportFiles: 1166,
    deployment: 'dpl_7pr7fHnvnCzTTFobhmPoEqmzuHmT',
    previousDeployment: 'dpl_7DSPzuzx65chanyNY4XGYp8SVPgr',
    operationId: 'v2-closed-stage-065237f-20261208-01',
    seal: 'd555e52a6589259efb768282e059585cc0e2e132ded9da89004a1aad090d090b',
    shardSetDigest: 'beccf71ac3eebb15eaa6b628bdbea2df4a7e960d3ba317d6dfb5fef119af9461',
    readerVersion: 1,
    expectedLivePids: 790,
    expectedHistoricalPids: 803,
    rollbackSafe: true,
    scope: 'PROTECTED_CLOSED_V2_RECOVERY_PROMOTE',
    stageArtifact: Object.freeze({ id: '16207478249', digest: 'sha256:3966c5894cbff30fcff148d7c2d69d1e7a8c299865315ae28f4d6fedaafc1375' }),
    reportArtifact: Object.freeze({ id: '16217083596', digest: 'sha256:06997088e72fe340e401318a9cdc1390af32ec139e605d47c067aff25aa4a323' }),
    claimArtifact: Object.freeze({ id: '16219187618', digest: 'sha256:7aa40c1f136f64cfb3845f24fecbfd73c653f8faac248da0175365909a17a787' }),
  }),
  Object.freeze({
    runId: '48202184397',
    stageRunId: '48201915467',
    runtimeSha: '22b08f7c9671f9ccfcd608ec59bea94614b764c8',
    packageTree: 'bc12ea445b30497e7b4880e5e908882dfacd76d2',
    verifiedExportFiles: 1174,
    deployment: 'dpl_CTpgxAmSzeMS18we4rfdGtk2RUkv',
    previousDeployment: 'dpl_7pr7fHnvnCzTTFobhmPoEqmzuHmT',
    operationId: 'v2-closed-stage-22b08f7-20261209-01',
    seal: '983b91a2112a0d4e5fc7c5f3cff96ce98cf067fd390e58605083cf6a72e7a925',
    shardSetDigest: 'beccf71ac3eebb15eaa6b628bdbea2df4a7e960d3ba317d6dfb5fef119af9461',
    readerVersion: 1,
    expectedLivePids: 790,
    expectedHistoricalPids: 803,
    rollbackSafe: true,
    scope: 'PROTECTED_CLOSED_V2_RECOVERY_PROMOTE',
    stageArtifact: Object.freeze({ id: '16235922553', digest: 'sha256:8aff694cb97e2924317232959ae40ab0210f7f9f3ce1786053384fdfdb8b2f6f' }),
    reportArtifact: Object.freeze({ id: '16236737047', digest: 'sha256:041ff7df925abd8acc13e3dae14a89ee0ae173ccdfad526dc5c5a8459eca8283' }),
    claimArtifact: Object.freeze({ id: '16237226730', digest: 'sha256:94aff39fc14bee89bdae0ee6ac3aa80c161f2ff4609b1d77cbd73523033c0ea8' }),
  }),
  Object.freeze({
    runId: '48212864583',
    stageRunId: '48212583581',
    runtimeSha: '8799e975597282495098e5d3a5f451d1a1d1bbe5',
    packageTree: '8092a062c32fb1eeb958f91f219449e731a86469',
    verifiedExportFiles: 1174,
    deployment: 'dpl_B7NvGZqZzip5Gnwq1Ven6u5eExFk',
    previousDeployment: 'dpl_CTpgxAmSzeMS18we4rfdGtk2RUkv',
    operationId: 'v2-closed-stage-8799e97-20261209-01',
    seal: '7d382d2a3c5228513496d24e8d9f8c3855fe1ab2bdf58ebc2329dd6849d7a83d',
    shardSetDigest: 'beccf71ac3eebb15eaa6b628bdbea2df4a7e960d3ba317d6dfb5fef119af9461',
    readerVersion: 1,
    expectedLivePids: 790,
    expectedHistoricalPids: 803,
    rollbackSafe: true,
    scope: 'PROTECTED_CLOSED_V2_RECOVERY_PROMOTE',
    stageArtifact: Object.freeze({ id: '16239863981', digest: 'sha256:3f5cf38046dde2ac36a6ae8e3a8b65f9ec39d20dc13de858c64f99a3130c08f4' }),
    reportArtifact: Object.freeze({ id: '16241891810', digest: 'sha256:c8589c2ff571aaf41f0c400b7486d816d7c5aae2f5019cfdf2063ce09cbc5f4f' }),
    claimArtifact: Object.freeze({ id: '16242616173', digest: 'sha256:f79167de0952e81877744575d3483ec4a194df39329b3261bd6777cef78000ef' }),
  }),
  Object.freeze({
    runId: '48234474566',
    stageRunId: '48234232243',
    runtimeSha: '0123960d79d3c7287c301dd88fcfdf7ef56449d9',
    packageTree: 'daf0c3187f165dfb76cb8805a57092a462e42b38',
    verifiedExportFiles: 1174,
    deployment: 'dpl_DmxjyW8LeNxW8vPpPRmHXfrASutz',
    previousDeployment: 'dpl_B7NvGZqZzip5Gnwq1Ven6u5eExFk',
    operationId: 'v2-closed-stage-0123960-20261209-01',
    seal: 'd10b29bdf783308e09d1bf767451727a91ad6036031f115b12ed997c95290630',
    shardSetDigest: '3dd07ce3b67d241b7f842ffd3ced2874f22c104514fced20a71c8c480cc6a88a',
    readerVersion: 1,
    expectedLivePids: 790,
    expectedHistoricalPids: 790,
    rollbackSafe: true,
    scope: 'PROTECTED_CLOSED_V2_RECOVERY_PROMOTE',
    stageArtifact: Object.freeze({ id: '16252275515', digest: 'sha256:2a2eaa7c73a054fe2f54753df6a0ca5a3167ace931949a459f9af4c8c3857827' }),
    reportArtifact: Object.freeze({ id: '16250887687', digest: 'sha256:af9194ee9920eac601664b379c9eeebe17dc401751c8da176ad8403919f0f75d' }),
    claimArtifact: Object.freeze({ id: '16251562021', digest: 'sha256:de4bfade73b97d9e8097bdc2161b7d92b2121eb23e424e367899f46f8a5bc515' }),
  }),
  Object.freeze({
    runId: '48341648327',
    stageRunId: '48341132877',
    runtimeSha: '7db87ba4f1bb85ecdbeec262fda35854eafb0cf2',
    packageTree: 'acf9f408bb9cd293583fa9f4cdc6bc8aa2163738',
    verifiedExportFiles: 1174,
    deployment: 'dpl_BTj5QqYnZJzaq83TP9bEeEEB5edQ',
    previousDeployment: 'dpl_DmxjyW8LeNxW8vPpPRmHXfrASutz',
    operationId: 'v2-closed-stage-7db87ba-20261209-02',
    seal: '035f1010cada0eae9b7804961a8cbfcbec3699bf5e966025e3a8dfd04e2ed718',
    shardSetDigest: '3dd07ce3b67d241b7f842ffd3ced2874f22c104514fced20a71c8c480cc6a88a',
    readerVersion: 1,
    expectedLivePids: 790,
    expectedHistoricalPids: 790,
    rollbackSafe: true,
    scope: 'PROTECTED_CLOSED_V2_RECOVERY_PROMOTE',
    stageArtifact: Object.freeze({ id: '16301689581', digest: 'sha256:4e098161974b2f77d3e16d888b436c7088bcb6e13ec6fbbd7781aefdc920633a' }),
    reportArtifact: Object.freeze({ id: '16304410599', digest: 'sha256:cf65cf560fc8523dce39606ddc974a0d01ee219e480f6f2671dbd004101d3d7a' }),
    claimArtifact: Object.freeze({ id: '16304196915', digest: 'sha256:0838687b57eed1cb0be1124cc1bb8913bf9fe81cc7368c3c37de5cb5e25e8e5b' }),
  }),
  Object.freeze({
    runId: '48360854465',
    stageRunId: '48360303372',
    runtimeSha: '94c4c015d9879d3d983db1f042a3dcd68d4389db',
    packageTree: '9584aff086e4c5485ded53010a317794d0822b90',
    verifiedExportFiles: 1174,
    deployment: 'dpl_Di5bdkymiPA3ZoCbUPnRxCYXUBM7',
    previousDeployment: 'dpl_BTj5QqYnZJzaq83TP9bEeEEB5edQ',
    operationId: 'v2-closed-stage-94c4c01-20261209-01',
    seal: '90de1f557399d3d0f2e9a3328b40ea2d61e4c8dce955922f7d280a48ca08db74',
    shardSetDigest: '3dd07ce3b67d241b7f842ffd3ced2874f22c104514fced20a71c8c480cc6a88a',
    readerVersion: 1,
    expectedLivePids: 790,
    expectedHistoricalPids: 790,
    rollbackSafe: true,
    scope: 'PROTECTED_CLOSED_V2_RECOVERY_PROMOTE',
    stageArtifact: Object.freeze({ id: '16310939601', digest: 'sha256:f4c200e7f7cc4da0083044b9b4d702b16ec6a811f2b7a1373ac42cfc2cb72e78' }),
    reportArtifact: Object.freeze({ id: '16313420882', digest: 'sha256:f368293494b8a62b311e137aa35615faca361698f8e52c0ee05321024ebb6766' }),
    claimArtifact: Object.freeze({ id: '16311209673', digest: 'sha256:79fb8011f823eb36d0e75a71d220a44e60970ab7fe09fba268dbd4d5286778aa' }),
  }),
  Object.freeze({
    runId: '48368300798',
    stageRunId: '48367887406',
    runtimeSha: 'c1daa20a8ea2c31374b4addfa559109227a6997d',
    packageTree: '412c5f21d7ed58c60241b882aa3aca33776c4c9d',
    verifiedExportFiles: 1174,
    deployment: 'dpl_9VmNNP9VHV9mf4Qu9mUdKmnq4neR',
    previousDeployment: 'dpl_Di5bdkymiPA3ZoCbUPnRxCYXUBM7',
    operationId: 'v2-closed-stage-c1daa20-20261209-01',
    seal: '125523536f765c518196252c825e5dff4b9544a4f405f6227f56b61d5508cc18',
    shardSetDigest: '3dd07ce3b67d241b7f842ffd3ced2874f22c104514fced20a71c8c480cc6a88a',
    readerVersion: 1,
    expectedLivePids: 790,
    expectedHistoricalPids: 790,
    rollbackSafe: true,
    scope: 'PROTECTED_CLOSED_V2_RECOVERY_PROMOTE',
    stageArtifact: Object.freeze({ id: '16313144918', digest: 'sha256:775d40e00c0a3e33268c0cc97a5df689df71f67fe57d4d3cbf0227893b0eac7e' }),
    reportArtifact: Object.freeze({ id: '16316042145', digest: 'sha256:85d8f33299fcb6462b0ea607bd2a558d8dbbf467be0250c445aaa99e8e529dac' }),
    claimArtifact: Object.freeze({ id: '16314764501', digest: 'sha256:edcc7aae5769edec80986dab96cba2aba1e123c54adf21b67bb508081b9f73dc' }),
  }),
  Object.freeze({
    runId: '48552304493',
    stageRunId: '48551834431',
    runtimeSha: '7cde0d6cc3a150e74fa1b8078a36be90c9845cac',
    packageTree: '6a44e36f9c2cd5b55cbd3b1195623ba854e35090',
    verifiedExportFiles: 1182,
    deployment: 'dpl_GccSiVTgaH19tcyFn1diLs5ZhSqj',
    previousDeployment: 'dpl_9VmNNP9VHV9mf4Qu9mUdKmnq4neR',
    operationId: 'v2-closed-stage-7cde0d6-20261210-01',
    seal: '04d642492fbc9e1d58ce5ebc0f30da5322907c22f827bc6dab919a0eb415f7fd',
    shardSetDigest: '3dd07ce3b67d241b7f842ffd3ced2874f22c104514fced20a71c8c480cc6a88a',
    readerVersion: 1,
    expectedLivePids: 810,
    expectedHistoricalPids: 790,
    rollbackSafe: true,
    scope: 'PROTECTED_CLOSED_V2_RECOVERY_PROMOTE',
    stageArtifact: Object.freeze({ id: '16408960137', digest: 'sha256:5c3ea0595a2aa6229587d2477c26b99fc765716b3d4ab42bc63672059b4e3bb4' }),
    reportArtifact: Object.freeze({ id: '16408631558', digest: 'sha256:10df2eda10359d1cdb57ad9733e090e49199b8fc121ff39aafa443f887ddaf7f' }),
    claimArtifact: Object.freeze({ id: '16407229987', digest: 'sha256:27f7bc5497a191d229385ae8c975ad55fc5af07d1b36899117b4ca0cbff1d3ff' }),
  }),
  Object.freeze({
    runId: '49057404833',
    stageRunId: '49056447425',
    runtimeSha: 'dc1ecebc2f457928248de9589c152e16fe1ddfee',
    packageTree: '8f80c33a73c320dfe10b8977e1476379cfc9598c',
    verifiedExportFiles: 1204,
    deployment: 'dpl_5BhQ6yWKvfAe8kBLZ2FndpaZFHJP',
    previousDeployment: 'dpl_GccSiVTgaH19tcyFn1diLs5ZhSqj',
    operationId: 'v2-closed-stage-dc1ecebc-20261212-01',
    seal: '86b40c2a97506ca96c8bf357f2eff3850cfe0adde1b768af5601d73444682efd',
    shardSetDigest: 'db15d61cc59cee48d2905b4bc9e1699e5bcdf68163699ceaa6446c6bd103ba85',
    readerVersion: 1,
    expectedLivePids: 811,
    expectedHistoricalPids: 790,
    rollbackSafe: true,
    scope: 'PROTECTED_CLOSED_V2_RECOVERY_PROMOTE',
    stageArtifact: Object.freeze({ id: '16652285114', digest: 'sha256:3ea3a69eaad04951e9a3dbe18d40e4cfc7f5cf3778c07d0952007bef16f0a668' }),
    reportArtifact: Object.freeze({ id: '16652590889', digest: 'sha256:1cc46cde8f0ef1b833a9941242e3956e02d6260c851b985fff29477316efe326' }),
    claimArtifact: Object.freeze({ id: '16652715186', digest: 'sha256:0fdcb994066d0f98f5d9c47bdff7940dd35e06bdd3b0155aa213c14b359357c0' }),
  }),
  Object.freeze({
    runId: '49130493572',
    stageRunId: '49120276778',
    runtimeSha: 'b4f2e737eed23580900a759538e32d5f601b20e7',
    packageTree: 'af23c7e45a8cdc86799f77632d7d2749e265c384',
    verifiedExportFiles: 1208,
    deployment: 'dpl_3P4U2Yj8KgdKsk6gT4RZyPo9A5Dn',
    previousDeployment: 'dpl_5BhQ6yWKvfAe8kBLZ2FndpaZFHJP',
    operationId: 'v2-closed-stage-b4f2e737-20261213-01',
    seal: 'dca17baf935f5f55d85336af08a685644e7713739241842e56a4946da12759fe',
    shardSetDigest: '633ec97a1ca041dbe7f384cb29594d3002e91a460c07741276b584c69265b22d',
    readerVersion: 1,
    expectedLivePids: 811,
    expectedHistoricalPids: 790,
    rollbackSafe: true,
    scope: 'PROTECTED_CLOSED_V2_RECOVERY_PROMOTE',
    stageArtifact: Object.freeze({ id: '16678627045', digest: 'sha256:2824c59bb8defc0d2108e61858b74deb4d509226366ad17eb72ca69a1f881a8c' }),
    reportArtifact: Object.freeze({ id: '16683087195', digest: 'sha256:e1c8f60a56ac02afac73a9b7c6479cae05fc3c5107e9aac7e558340bb2f73618' }),
    claimArtifact: Object.freeze({ id: '16682189973', digest: 'sha256:fdef26c0ca09f5ef852ed2e1c88128e3f69efbc5a6f0697cd8fab8dcba787eea' }),
  }),
  Object.freeze({
    runId: '49205974694',
    stageRunId: '49198069272',
    runtimeSha: 'f3aa4164007e2c6c4eecfcaa9a39ede07c6f41d8',
    packageTree: '6b1757d7f9e04452ec9935d15a047b8c0b66ecf8',
    verifiedExportFiles: 1213,
    deployment: 'dpl_Dy6fjBNYq6ohSpffGK51jwodV9Lp',
    previousDeployment: 'dpl_3P4U2Yj8KgdKsk6gT4RZyPo9A5Dn',
    operationId: 'v2-closed-stage-f3aa4164-20261214-01',
    seal: 'd8fe572f94f367cfc7ef2aa0bcb5cd1da7ab61aedb5c43a076b0eba062450cce',
    shardSetDigest: '1359d879225870a9abef8255f3fa1efee573b8b66f6dfe434c4b7f97e3298f45',
    readerVersion: 1,
    expectedLivePids: 811,
    expectedHistoricalPids: 790,
    rollbackSafe: true,
    scope: 'PROTECTED_CLOSED_V2_RECOVERY_PROMOTE',
    stageArtifact: Object.freeze({ id: '16711068916', digest: 'sha256:273e43c6dae5188041d766da3f555a24b39f89146f77222598ee3c7d6d9c398d' }),
    reportArtifact: Object.freeze({ id: '16713474887', digest: 'sha256:f8a20fc249fa72bfa5f4f22e3ac14f419dcc79dae4fb52cf36d8366212328d7d' }),
    claimArtifact: Object.freeze({ id: '16714112893', digest: 'sha256:35e5bf6d8e9b402195081fe85967681d422f099bc49304b15eabcb3fc54901c1' }),
  }),
  Object.freeze({
    runId: '49212934756',
    stageRunId: '49212140973',
    runtimeSha: 'ddf7d562f55e7ec88de9bfda78c41eb76e75d0f9',
    packageTree: '56ce263f2e87bd44d6acc233f03695d4bb9b448c',
    verifiedExportFiles: 1213,
    deployment: 'dpl_BW3GXNhJ57dNDMe8CU3e9p4ogoUS',
    previousDeployment: 'dpl_Dy6fjBNYq6ohSpffGK51jwodV9Lp',
    operationId: 'v2-closed-stage-ddf7d562-20261214-01',
    seal: 'db71eaed61614516945ac54fa6f001d475957890989d150814def11eb6ff79f8',
    shardSetDigest: '68cd493606fee8e28a504a1a3050f892cad6ddc82fa024e3210af45a47cf37fe',
    readerVersion: 1,
    expectedLivePids: 811,
    expectedHistoricalPids: 790,
    rollbackSafe: true,
    scope: 'PROTECTED_CLOSED_V2_RECOVERY_PROMOTE',
    stageArtifact: Object.freeze({ id: '16717221375', digest: 'sha256:f663f3850feb65ec22c003aa7edc1886959d2711b13d4c3572b4163e1bbee0e1' }),
    reportArtifact: Object.freeze({ id: '16717371884', digest: 'sha256:044cf691d5f1ec330ab12bcffde6a66ca83042ac061f22cff215a1de07b0d959' }),
    claimArtifact: Object.freeze({ id: '16718070735', digest: 'sha256:8febe7574e7a9025470232a5814f9c5c400f74667235c506cf9412b7ec47678a' }),
  }),
  Object.freeze({
    runId: '49228864883',
    stageRunId: '49228370119',
    runtimeSha: '1da17f28fbaf2f280920ff8ab8018e64664af026',
    packageTree: '753073b58f66575c7d02fb111675e8a8b3a9a1d7',
    verifiedExportFiles: 1215,
    deployment: 'dpl_BPaZfFbsiZMDf6XGZMb1wG9HqUz6',
    previousDeployment: 'dpl_BW3GXNhJ57dNDMe8CU3e9p4ogoUS',
    operationId: 'v2-closed-stage-1da17f28-20261214-01',
    seal: 'efe77f3d58d40a3f6a57d1eea8ec69431c1a51f0789f7c241473024b8bff6e88',
    shardSetDigest: '3cead990ddb9a7f315a8aa903bb952570467944a97ceb59264840914bf363892',
    readerVersion: 1,
    expectedLivePids: 811,
    expectedHistoricalPids: 790,
    rollbackSafe: true,
    scope: 'PROTECTED_CLOSED_V2_RECOVERY_PROMOTE',
    stageArtifact: Object.freeze({ id: '16724725079', digest: 'sha256:855579c10f5a303cac4362e3971eb96d45f3ca830b447785d6de21eeceb170c5' }),
    reportArtifact: Object.freeze({ id: '16724431187', digest: 'sha256:45088b5f128a97fe3b89607f88320acc4979f3fbbb7310a84a3aed384a7820d2' }),
    claimArtifact: Object.freeze({ id: '16723209392', digest: 'sha256:b5532ff7e0743cf1181542142bab662bc0c0763048aeaf1818e7235d8183489e' }),
  }),
  Object.freeze({
    runId: '49292634714',
    stageRunId: '49291883951',
    runtimeSha: 'eb8fb38839f3568828c3b012891ff1fecfa612ee',
    packageTree: 'b436fccba6c7f44e1e66308818c3a88790e5d166',
    verifiedExportFiles: 1222,
    deployment: 'dpl_A5JASrfzTL8dw738DvekPAUCHeu8',
    previousDeployment: 'dpl_BPaZfFbsiZMDf6XGZMb1wG9HqUz6',
    operationId: 'v2-closed-stage-eb8fb388-20261214-01',
    seal: '512f206b4300da5393e8f9bc82f802fda56c3129b602fb0e07e539a95fbdd6d0',
    shardSetDigest: '03411d7509bc19e3fce31de9ac80ac713434a406b4345256d38bbb6fcb8a74d9',
    readerVersion: 1,
    expectedLivePids: 811,
    expectedHistoricalPids: 790,
    rollbackSafe: true,
    scope: 'PROTECTED_CLOSED_V2_RECOVERY_PROMOTE',
    stageArtifact: Object.freeze({ id: '16752908322', digest: 'sha256:08a221892bd83e2c75ce8d9291e6b1fa6b5c8e01fe8328cab357c81a8393150f' }),
    reportArtifact: Object.freeze({ id: '16753494799', digest: 'sha256:6ef15de53a5d2182858d4658c2740464c0b972cb8eea8cfcf0a8b02fbc73b6d3' }),
    claimArtifact: Object.freeze({ id: '16753564624', digest: 'sha256:ca8cd4c393a64e4eadd4aa73795565b9a63b6d2ffc015cd09eea9b81747f5552' }),
  }),
  Object.freeze({
    runId: '49463628752',
    stageRunId: '49462877910',
    runtimeSha: 'cac204dd70890baee7bbdc2a188e67a8e8d385e6',
    packageTree: 'd1dc244852c21f337dcf9d8719e7b64f0a01540c',
    verifiedExportFiles: 1233,
    deployment: 'dpl_CQfU4ft7KYwCDYoArT7UqbtsZZdY',
    previousDeployment: 'dpl_A5JASrfzTL8dw738DvekPAUCHeu8',
    operationId: 'v2-closed-stage-cac204dd-20261215-01',
    seal: 'b0094defe988f9b36f316ee07b779b854a4ceb544b1db39bde2d5aadf8a7e1fd',
    shardSetDigest: '54255ae5f190d3616aaaa0e30e3b8addf7e0db7ca4229e72b047b11f8d8b9731',
    readerVersion: 1,
    expectedLivePids: 811,
    expectedHistoricalPids: 790,
    rollbackSafe: true,
    scope: 'PROTECTED_CLOSED_V2_RECOVERY_PROMOTE',
    stageArtifact: Object.freeze({ id: '16842962567', digest: 'sha256:cc21bd2d3fd92eba81257b63ddb78f179252bb3897a0265190e8383cd1ea7929' }),
    reportArtifact: Object.freeze({ id: '16843677610', digest: 'sha256:a9739d9ec6f7f9027fdcf60f626dcbcb966bd9efe93e0c1db9062a8fea4e55b3' }),
    claimArtifact: Object.freeze({ id: '16842724367', digest: 'sha256:c656fa6ece6a03296d8afc84d7e6c2cd602599410ff4b3f524ed5267b91eb9dd' }),
  }),
  Object.freeze({
    runId: '49473380576',
    stageRunId: '49472993970',
    runtimeSha: '4232929bd183ed44e421fa590fb33c381b35bb2e',
    packageTree: '01f1ab7a872aa446c9e05fffb478e7c061c705d9',
    verifiedExportFiles: 1239,
    deployment: 'dpl_FFTYLb32756ykS2KfFUVZhWmJp18',
    previousDeployment: 'dpl_CQfU4ft7KYwCDYoArT7UqbtsZZdY',
    operationId: 'v2-closed-stage-4232929b-20261215-01',
    seal: '34729b9d2f45f2f2ade8cbc28ebc5b79add72875b51ebf2433799b4a7c40f5c9',
    shardSetDigest: '2285ad05eaf4df9afbf1a4c14486fd7517c8c7e9985f51511e77fc63cff92eb0',
    readerVersion: 1,
    expectedLivePids: 811,
    expectedHistoricalPids: 790,
    rollbackSafe: true,
    scope: 'PROTECTED_CLOSED_V2_RECOVERY_PROMOTE',
    stageArtifact: Object.freeze({ id: '16847852725', digest: 'sha256:a096ce02eb5efa3661543eea3deee977287fea8cf05a7f590657233186f6e497' }),
    reportArtifact: Object.freeze({ id: '16848375994', digest: 'sha256:1d886373e96527e6d6e15e6da40516b63976cb8fd216a4a88996109ed84252d5' }),
    claimArtifact: Object.freeze({ id: '16847359271', digest: 'sha256:5e28bf3e4db698253e4c853b082eb3796bc34825d5ae9444bf5ff62a8a0067dc' }),
  }),
  Object.freeze({
    runId: '49530030346',
    stageRunId: '49529377509',
    runtimeSha: '696b5ad9a73b64b71981764b279b52f78efe6493',
    packageTree: 'd6496ea68af55614a482e1b86091a2eaafa9e26b',
    verifiedExportFiles: 1242,
    deployment: 'dpl_5d6Lcu52L64MeWJ7jP4WUguLy572',
    previousDeployment: 'dpl_FFTYLb32756ykS2KfFUVZhWmJp18',
    operationId: 'v2-closed-stage-696b5ad9-20261215-01',
    seal: '444cdf513257e348fcab992c1bbf20798d3b4881cc4d7375c61d6ac82923fb36',
    shardSetDigest: '18a36c810dc8159bfa86ac0128d5a24af87bf9e9471f969109aa1cec45694f9e',
    readerVersion: 1,
    expectedLivePids: 811,
    expectedHistoricalPids: 790,
    rollbackSafe: true,
    scope: 'PROTECTED_CLOSED_V2_RECOVERY_PROMOTE',
    stageArtifact: Object.freeze({ id: '16873116349', digest: 'sha256:804922caa894d2c9a992c6edf7b7d815fa7be5779bfa087f466b8c3691d85b35' }),
    reportArtifact: Object.freeze({ id: '16873770695', digest: 'sha256:d77b51d33721dbd977003fdbe61966c35065adc048a8d9c4af4ee654c0162ab5' }),
    claimArtifact: Object.freeze({ id: '16872958233', digest: 'sha256:9ba188641ee54dbbadb080913f67584e2b81e478e722e5f6bd9291e5cef3668f' }),
  }),
  Object.freeze({
    runId: '49698445981',
    stageRunId: '49697948431',
    runtimeSha: '08c6128a60b0dd9af0ebadedae14605f3aa1874e',
    packageTree: '7d6b7eb245422a879d85f11e4f6e6a7e561a6b97',
    verifiedExportFiles: 1250,
    deployment: 'dpl_7QXQ6BBtgoAc3U7VX1i9GXLz5bJA',
    previousDeployment: 'dpl_5d6Lcu52L64MeWJ7jP4WUguLy572',
    operationId: 'v2-closed-stage-08c6128a-20261216-01',
    seal: '88e100c551cad2bf356951451e8227268f1acf10df24f44ac7a76443ccb953c9',
    shardSetDigest: '248007536fb607bbab31246b02788ba08e596dc00e504398c5f337f29523359a',
    readerVersion: 1,
    expectedLivePids: 811,
    expectedHistoricalPids: 790,
    rollbackSafe: true,
    scope: 'PROTECTED_CLOSED_V2_RECOVERY_PROMOTE',
    stageArtifact: Object.freeze({ id: '16953752045', digest: 'sha256:3a876ebda0de4294b4bb2c04729ec04e65319c00e395f3e19d5f76ec867c9a31' }),
    reportArtifact: Object.freeze({ id: '16954676122', digest: 'sha256:8fd1e5905e8877070e89e9368270df672bd7b4ba032614820eabcd665a2df08a' }),
    claimArtifact: Object.freeze({ id: '16953702278', digest: 'sha256:09eeb56d666e4191a5dcc8b2a280a3705d7de14ae59ab5406d179aaf74c33908' }),
  }),
  Object.freeze({
    runId: '49723976728',
    stageRunId: '49723572018',
    runtimeSha: '5fe1b81a4a9ea65df1e48ecda0e2c2fb307782f9',
    packageTree: 'b41a12b2b8f12f0eb6d34f9b2745eb8f076708a9',
    verifiedExportFiles: 1258,
    deployment: 'dpl_GsG8f8HLPadKdNK8ALxFQs9WXQTD',
    previousDeployment: 'dpl_7QXQ6BBtgoAc3U7VX1i9GXLz5bJA',
    operationId: 'v2-closed-stage-5fe1b81a-20261216-01',
    seal: '04bc8af78a3a6b643c12de5692a37ff327d9d28fb492f51f22520d0db9c76ef4',
    shardSetDigest: '6c0ce8dce53210e0fd2a3b96d2063a4a3f514c3a6361988a6683ed9e3c2de241',
    readerVersion: 1,
    expectedLivePids: 811,
    expectedHistoricalPids: 790,
    rollbackSafe: true,
    scope: 'PROTECTED_CLOSED_V2_RECOVERY_PROMOTE',
    stageArtifact: Object.freeze({ id: '16963599520', digest: 'sha256:29a63f183bd4a7cc08476b660f9c1643a44090052d1d5f1fdb53c8d10b2048f7' }),
    reportArtifact: Object.freeze({ id: '16964957237', digest: 'sha256:43a74af98cea3fedc5047548e46264bb685bf3daa846e87cdeb4b8846cdc4804' }),
    claimArtifact: Object.freeze({ id: '16965021785', digest: 'sha256:ee7c31c63f6fe3f27cbc9177aaedcec5e6193ff65a226c0492daba73858dbc08' }),
  }),
  Object.freeze({
    runId: '49791394913',
    stageRunId: '49790859199',
    runtimeSha: 'b111f921b6b22932767c2cb4636ec94bb895c6c5',
    packageTree: '3e8c4ad9d1d970ef74608709cde93d9f94878b08',
    verifiedExportFiles: 1271,
    deployment: 'dpl_7RUwgpX1c5wJ4FwduAYuoVbbD9hJ',
    previousDeployment: 'dpl_GsG8f8HLPadKdNK8ALxFQs9WXQTD',
    operationId: 'v2-closed-stage-b111f921-20261216-01',
    seal: '5daa2420aa2d7f0fa0946815515cb5adf25ab8bad6b6e3987da88b0fce41dec2',
    shardSetDigest: 'f1e15b7fea601e47d4c375340366e7cb062ee70a5536325b3a8b996b3e29272c',
    readerVersion: 1,
    expectedLivePids: 811,
    expectedHistoricalPids: 790,
    rollbackSafe: true,
    scope: 'PROTECTED_CLOSED_V2_RECOVERY_PROMOTE',
    stageArtifact: Object.freeze({ id: '16994244782', digest: 'sha256:ce9b3b5b75cf2f8ce637774339f364faa37dbd2217dd6dd3a1a3cb43620d28f8' }),
    reportArtifact: Object.freeze({ id: '16994684703', digest: 'sha256:783b3b329839060a0061042debc9b21a5390c34a9b105e7541bd7292af229326' }),
    claimArtifact: Object.freeze({ id: '16995934626', digest: 'sha256:391c89d1eb4109cc5ce0431d278f49cf479057b306c40a4e481b5c02e9473d1b' }),
  }),
  Object.freeze({
    runId: '49807134987',
    stageRunId: '49806614971',
    runtimeSha: 'd77615d3ca088a7f780abb3bd798b98d7f32ffce',
    packageTree: '5508d2949f0d98fd059d496a58a8e5baf8148767',
    verifiedExportFiles: 1272,
    deployment: 'dpl_B1tvq2EuofBabZLcpHH5nz4wMiXS',
    previousDeployment: 'dpl_7RUwgpX1c5wJ4FwduAYuoVbbD9hJ',
    operationId: 'v2-closed-stage-d77615d3-20261216-01',
    seal: '53df948c720817a26af6ca044887f36fb66b751406514a73538d8a8c5bdc4b28',
    shardSetDigest: '64d238ac405688a1ffc59d96a13286aff966aa93c518b7a699e43478e0c6cfcb',
    readerVersion: 1,
    expectedLivePids: 811,
    expectedHistoricalPids: 790,
    rollbackSafe: true,
    scope: 'PROTECTED_CLOSED_V2_RECOVERY_PROMOTE',
    stageArtifact: Object.freeze({ id: '17003904182', digest: 'sha256:b6da4278912e3fb2f63fe41190c9750907f090d287b31facc7eb243c67a5af12' }),
    reportArtifact: Object.freeze({ id: '17002679876', digest: 'sha256:5a7d6aa30d102b79c215d523c84eeddb70496dff89e3d0779969e408d5864381' }),
    claimArtifact: Object.freeze({ id: '17003789047', digest: 'sha256:bbbffd84e5eaa6ebce3b2d154474a075f83de8d5122a4756df04a0a1eb2f541a' }),
  }),
  Object.freeze({
    runId: '49951457468',
    stageRunId: '49951015635',
    runtimeSha: 'd7f0f2f9190bca90a85ae27712368835d37270db',
    packageTree: '1b977df644e3aff5f205e96d1911338beb6d4476',
    verifiedExportFiles: 1275,
    deployment: 'dpl_AzLzFgAcfhWPd3VfymAnWpe3L2fY',
    previousDeployment: 'dpl_B1tvq2EuofBabZLcpHH5nz4wMiXS',
    operationId: 'v2-closed-stage-d7f0f2f9-20261217-01',
    seal: 'e953eefe5344abbc88f3c967d790a9b4e95e39ffd6624276da7973c2be737aa3',
    shardSetDigest: '17c4349cc799ed919a84853290636f5bd22d28dca387d36ad2b34e5774d3370b',
    readerVersion: 1,
    expectedLivePids: 811,
    expectedHistoricalPids: 790,
    rollbackSafe: true,
    scope: 'PROTECTED_CLOSED_V2_RECOVERY_PROMOTE',
    stageArtifact: Object.freeze({ id: '17068957445', digest: 'sha256:b10b11a568a0a2a3c2994bd34995bfe3f7aa803e3a39b46ec512227f76a19fb6' }),
    reportArtifact: Object.freeze({ id: '17069299691', digest: 'sha256:77420569259d9683c4ba1d0185c16ebccd11d40580deb224e1b5de706ae89307' }),
    claimArtifact: Object.freeze({ id: '17068803552', digest: 'sha256:5431a49237116cb45dff644b22b87aec97e270ab5287dad9c5007b43f6630928' }),
  }),
  Object.freeze({
    runId: '49971341439',
    stageRunId: '49970927850',
    runtimeSha: 'a8ce2d4276412a4099b69f7aac345c1bcf508b05',
    packageTree: '63f9e182fa74175fe42cfd2457c7a5dceff2620a',
    verifiedExportFiles: 1278,
    deployment: 'dpl_GwtY3Ui3v6DyLACrZxkMWoPrSNnZ',
    previousDeployment: 'dpl_AzLzFgAcfhWPd3VfymAnWpe3L2fY',
    operationId: 'v2-closed-stage-a8ce2d42-20261217-01',
    seal: '89683a00825832f9622d6ad819c93167d643e01cdf7823b5672a27e2fc35594b',
    shardSetDigest: '7ac726d5ebbd4735d098aebe6346b38d544f3ce4a26e2cc71661a8d46df86ab1',
    readerVersion: 1,
    expectedLivePids: 817,
    expectedHistoricalPids: 790,
    rollbackSafe: true,
    scope: 'PROTECTED_CLOSED_V2_RECOVERY_PROMOTE',
    stageArtifact: Object.freeze({ id: '17078686393', digest: 'sha256:76ff0c4e780d7225d432de30369cc8c2c568f67ed7738461de0f41fce78db02a' }),
    reportArtifact: Object.freeze({ id: '17078417033', digest: 'sha256:832d1ea9e1c9f6a0f39ab86b72610f8f8b56b9ee4ce1a7f57b3275de5263b931' }),
    claimArtifact: Object.freeze({ id: '17078044844', digest: 'sha256:2e8fa75dc16237fb132bbcdaf1503487d7b787c9e14b4ea6b57f3fb0458e3334' }),
  }),
  Object.freeze({
    runId: '50057872858',
    stageRunId: '50055913930',
    runtimeSha: 'f50e4b7e1e276ff27a5048f3b5475ae6d8a75f7f',
    packageTree: 'd1dd567d6385ebb4c902b693a83b0f63897047b0',
    verifiedExportFiles: 1281,
    deployment: 'dpl_DHhWFpsP5g1bKZYzfhPepqcLbfjA',
    previousDeployment: 'dpl_GwtY3Ui3v6DyLACrZxkMWoPrSNnZ',
    operationId: 'v2-closed-stage-f50e4b7e-20261217-01',
    seal: 'c4bb9cd82766aa3d7a24103a10760ffac15dff5563c2bdef78dd2b85c6601284',
    shardSetDigest: 'cb0449a7fee33b813c6d2d09c5d17295ec0c78a0edb0855e222d204015c713c0',
    readerVersion: 1,
    expectedLivePids: 817,
    expectedHistoricalPids: 790,
    rollbackSafe: true,
    scope: 'PROTECTED_CLOSED_V2_RECOVERY_PROMOTE',
    stageArtifact: Object.freeze({ id: '17118570710', digest: 'sha256:fadfabef42ff6b82fd31449bf8260293d749d9f7ab9dd505939c3cc4b50cb689' }),
    reportArtifact: Object.freeze({ id: '17118841992', digest: 'sha256:8c954cc980ba8e1e784c910997e379edeb25d97c48ee43c4c31e15517d3323cf' }),
    claimArtifact: Object.freeze({ id: '17119137301', digest: 'sha256:78630dadd532b302a772b69ac041e2bda727aceb4833c47c5a2cbb6eaf0eac7e' }),
  }),
  Object.freeze({
    runId: '50074720343',
    stageRunId: '50074068880',
    runtimeSha: '09bc4160f0ec3d310f8990e894703bbae5c95096',
    packageTree: '2f5b85a55f09c4d049e128e5c3e36eb16bc55c20',
    verifiedExportFiles: 1282,
    deployment: 'dpl_257s1gWQPPdpGPMgtojzvV51gTsf',
    previousDeployment: 'dpl_DHhWFpsP5g1bKZYzfhPepqcLbfjA',
    operationId: 'v2-closed-stage-09bc4160-20261217-01',
    seal: '124d7f44d923dba1de77fd7123bfa69157871e70c3d579f38d2c00f6e4458aae',
    shardSetDigest: 'c1d96feb01f333b77cca3e1139593cc17b973ac1135ae285efdb969ae922c22e',
    readerVersion: 1,
    expectedLivePids: 817,
    expectedHistoricalPids: 790,
    rollbackSafe: true,
    scope: 'PROTECTED_CLOSED_V2_RECOVERY_PROMOTE',
    stageArtifact: Object.freeze({ id: '17126645975', digest: 'sha256:fcc3e8fcac764ef3c0b6e8feb0c739267ec3a4b8c1b1863158f5b4c4ae8eb3ec' }),
    reportArtifact: Object.freeze({ id: '17126791301', digest: 'sha256:5de67ea02381c31eefeea8d44855db43b57e0ac0cbdfdb9d8960aeb6a2814dc7' }),
    claimArtifact: Object.freeze({ id: '17127365185', digest: 'sha256:e51a3f7a5753ee5509ed0dec59e5b63ea018e9eab16596ecb0128cc0e44b8fe9' }),
  }),
  Object.freeze({
    runId: '50322728938',
    stageRunId: '50322080628',
    runtimeSha: '23144697f5ea9e0e16d2f848ef51b16e0edea9bc',
    packageTree: 'd11b54f2c75c6417d337988e78f0594e8ea52ee9',
    verifiedExportFiles: 1355,
    deployment: 'dpl_GvxSrfw4Sf1FsY1Eq49WUZH9Kumd',
    previousDeployment: 'dpl_257s1gWQPPdpGPMgtojzvV51gTsf',
    operationId: 'v2-closed-stage-23144697-20261218-01',
    seal: '1aa0feb06e8d1dc35c19afb1e7143b1a24472a5ff5ac297e2c31a8a47841d615',
    shardSetDigest: 'cfb18705261c649fb2bc95f7ba36b5d18310fb5931cf7774725b336869ea0009',
    readerVersion: 1,
    expectedLivePids: 817,
    expectedHistoricalPids: 790,
    rollbackSafe: true,
    scope: 'PROTECTED_CLOSED_V2_RECOVERY_PROMOTE',
    stageArtifact: Object.freeze({ id: '17236409004', digest: 'sha256:2259ccece2535f1ca396cd5974cada9a4e887c92ddcb2ee5a3f676d1299b8401' }),
    reportArtifact: Object.freeze({ id: '17238436782', digest: 'sha256:f3cdc5b050ec9717dc0ba9aa0687f1d45f088a6356f42f7356595fb8352e1e83' }),
    claimArtifact: Object.freeze({ id: '17239260684', digest: 'sha256:15718ab02fa15d70ea79435288357ddb99c773253c493682fa4f84ca5254b227' }),
  }),
  Object.freeze({
    runId: '50423951664',
    stageRunId: '50423519719',
    runtimeSha: 'd7d31514b9c2d7f25a17fc3701fb92dfce750e61',
    packageTree: '801e527eea8c81b6d75e29c21e5f6575f8d92ca9',
    verifiedExportFiles: 1394,
    deployment: 'dpl_8TWsAZLLxpz2dkYXkT4a5nCHqud5',
    previousDeployment: 'dpl_GvxSrfw4Sf1FsY1Eq49WUZH9Kumd',
    operationId: 'v2-closed-stage-d7d31514-20261219-01',
    seal: 'a2a3774f35e7b59afaec7054c6365d5ab121c1da0452857613b633023a1d25d1',
    shardSetDigest: '7423012afa8d80b057a8c97b4aab2711e6ebd8dc72d9b08a6420d286091a6379',
    readerVersion: 1,
    expectedLivePids: 817,
    expectedHistoricalPids: 790,
    rollbackSafe: true,
    scope: 'PROTECTED_CLOSED_V2_RECOVERY_PROMOTE',
    stageArtifact: Object.freeze({ id: '17282842255', digest: 'sha256:77f71a4907b6e69b657e893e4767730e7dc9f27e02a9b805d602e5ed10d5e924' }),
    reportArtifact: Object.freeze({ id: '17282791690', digest: 'sha256:0f8e13ed2bf2cfdabb6982dd2bbe4848c26b7adc9dd8c7398a9dad9948601637' }),
    claimArtifact: Object.freeze({ id: '17282512736', digest: 'sha256:cecda70d0b2a9043190374df86d3cfc91fb431fa2ea22422ca50ff618bf14520' }),
  }),
  Object.freeze({
    runId: '50687570583',
    stageRunId: '50685767127',
    runtimeSha: '32ddd21e3a7b25a80beaacc7f5d04b89c9377a38',
    packageTree: '2ae175091b689f3458f68e81fd0a232cf68588a2',
    verifiedExportFiles: 1499,
    deployment: 'dpl_7fTuvhRTauWGiMnCW4BQKL1yLe7S',
    previousDeployment: 'dpl_8TWsAZLLxpz2dkYXkT4a5nCHqud5',
    operationId: 'v2-closed-stage-32ddd21e-20261220-01',
    seal: '387afc9cba5166fdf56d1346e8cee35c1b228d87c230758e63a190b95d1ab211',
    shardSetDigest: 'fbac2d92a6e79f4a33768c105e73cabe099165b7d5db3b8c88adb2187cfcd761',
    readerVersion: 1,
    expectedLivePids: 817,
    expectedHistoricalPids: 790,
    rollbackSafe: true,
    scope: 'PROTECTED_CLOSED_V2_RECOVERY_PROMOTE',
    stageArtifact: Object.freeze({ id: '17390002740', digest: 'sha256:37dd7577537568993b08a7e4e92e967915d003d1ad85a13d99c19a45ec12f5fe' }),
    reportArtifact: Object.freeze({ id: '17390723412', digest: 'sha256:d4dc2f46c69114e9c620b2ec8e5f439f27f348b2dd768d16a229bd0596be2343' }),
    claimArtifact: Object.freeze({ id: '17390723210', digest: 'sha256:322cd86d1b0214f807d51b20b07b12137c4e74d3996a20a00bd34dcd186a0fb0' }),
  }),
  Object.freeze({
    runId: '50694952817',
    stageRunId: '50694640870',
    runtimeSha: 'fbaf34eeeece5e2f819cae036f123ea19f5c869a',
    packageTree: '0c19a64c04ef40153d414a049fbb68566233c2f1',
    verifiedExportFiles: 1499,
    deployment: 'dpl_DnHaj5Hp49YP652SeLWuYDAENURR',
    previousDeployment: 'dpl_7fTuvhRTauWGiMnCW4BQKL1yLe7S',
    operationId: 'v2-closed-stage-fbaf34ee-20261220-01',
    seal: '3c50550f54a226d97992973fe415b869a49cc789ca665e4490cc093b67a36a40',
    shardSetDigest: '9d7667463ca026e6c5ce47447961e4d1107ff72efaab510fcf729769cf611853',
    readerVersion: 1,
    expectedLivePids: 817,
    expectedHistoricalPids: 790,
    rollbackSafe: true,
    scope: 'PROTECTED_CLOSED_V2_RECOVERY_PROMOTE',
    stageArtifact: Object.freeze({ id: '17393208705', digest: 'sha256:a5fa0dfab7786f276519770871f3c06afcbe67ac209c85675c87c7ff0825485a' }),
    reportArtifact: Object.freeze({ id: '17393447729', digest: 'sha256:bdcebd44ec1db49843015a3367da17cc4013cc099d27a16aa2b5137c4d842a97' }),
    claimArtifact: Object.freeze({ id: '17393901500', digest: 'sha256:28cb8a3e505501b7b66204915cc59ba9bb5c95212b822122245ea1c2fe08ca7b' }),
  }),
  Object.freeze({
    runId: '50900220422',
    stageRunId: '50860273548',
    runtimeSha: '84b5ffd22784407fccde9820ae41c91f118f4377',
    packageTree: 'e9305fc917e1f1f306d302f1c0698563a2a5f8df',
    verifiedExportFiles: 1514,
    deployment: 'dpl_EazVNChjydsFZA81xzXDkGB2gxKG',
    previousDeployment: 'dpl_DnHaj5Hp49YP652SeLWuYDAENURR',
    operationId: 'v2-closed-stage-84b5ffd2-20261221-01',
    seal: 'f82b31cb7bf3720f21cf8f27ffd427fa5daf0d54787a63ca1c6f03007135180c',
    shardSetDigest: '9baca2ad9da19fb3310389eeba942f0f9624ff22a9912c051733a94c11d04065',
    readerVersion: 1,
    expectedLivePids: 811,
    expectedHistoricalPids: 790,
    rollbackSafe: true,
    scope: 'PROTECTED_CLOSED_V2_RECOVERY_PROMOTE',
    stageArtifact: Object.freeze({ id: '17464230902', digest: 'sha256:0b918b4f24887672bb9e4e5b52a30fe4e7a979543da886de4486c893a82a4bca' }),
    reportArtifact: Object.freeze({ id: '17479539666', digest: 'sha256:af1f545887d2b11736759e8aa01c7c26e2c0589aebd6fb26f557d884ea7470e6' }),
    claimArtifact: Object.freeze({ id: '17479584319', digest: 'sha256:12979fa9c41c726dde722ca6b3202d4b45cbf0788e9f3eb10e7a30fa753b1cb6' }),
  }),
  Object.freeze({
    runId: '50944745884',
    stageRunId: '50936960274',
    runtimeSha: '82cd3221bd2f6046d55b8da741f613d3a7305f16',
    packageTree: 'fa32fafd147853b4c5a3987d7c3000f183ca6274',
    verifiedExportFiles: 1515,
    deployment: 'dpl_CJWCXucyce1YNyfouoJF2AnSsY92',
    previousDeployment: 'dpl_EazVNChjydsFZA81xzXDkGB2gxKG',
    operationId: 'v2-closed-stage-82cd3221-20261222-01',
    seal: '24ca77979a25163a7d2db76710e1ba98bddf9d473748d0983bc6efbe1fb93512',
    shardSetDigest: '9baca2ad9da19fb3310389eeba942f0f9624ff22a9912c051733a94c11d04065',
    readerVersion: 1,
    expectedLivePids: 811,
    expectedHistoricalPids: 790,
    rollbackSafe: true,
    scope: 'PROTECTED_CLOSED_V2_RECOVERY_PROMOTE',
    stageArtifact: Object.freeze({ id: '17495879355', digest: 'sha256:0046d9e8f6a5df7f11edfed8412dd0df06741f294d0433ac061a47ff5dde55de' }),
    reportArtifact: Object.freeze({ id: '17498484296', digest: 'sha256:26bd7bd3e2534a434e9e37f244a6a2a5e52d300bcad6c6377e350ac07f94d0b6' }),
    claimArtifact: Object.freeze({ id: '17499731147', digest: 'sha256:b195d34f674cda8953d690b865c4817933c95c63e8f20708315341b56be87b98' }),
  }),
  Object.freeze({
    runId: '50975825378',
    stageRunId: '50974540460',
    runtimeSha: 'c4ca4fe3ec9523568f6106b3785869537f33ff14',
    packageTree: '984b36ba33c89316756cf9f2dc766b09517c5ee8',
    verifiedExportFiles: 1517,
    deployment: 'dpl_5MS2Xuqy9p9XwCjNCw8H9gDCbymm',
    previousDeployment: 'dpl_CJWCXucyce1YNyfouoJF2AnSsY92',
    operationId: 'v2-closed-stage-c4ca4fe3-20261222-01',
    seal: '82f26a34b1e538573775789fcc5a7924e78e62b63105223d93d1071a41cae3fa',
    shardSetDigest: '9baca2ad9da19fb3310389eeba942f0f9624ff22a9912c051733a94c11d04065',
    readerVersion: 1,
    expectedLivePids: 811,
    expectedHistoricalPids: 790,
    rollbackSafe: true,
    scope: 'PROTECTED_CLOSED_V2_RECOVERY_PROMOTE',
    stageArtifact: Object.freeze({ id: '17511554593', digest: 'sha256:dc7c3d70a4f4742c6604ba6941a8ff635c7260d8436dbfa401f0abc1d6e52341' }),
    reportArtifact: Object.freeze({ id: '17512188490', digest: 'sha256:9c63aed9a609b5db7980e846729787201ba41f283280368ad5c0edecf9fb83e3' }),
    claimArtifact: Object.freeze({ id: '17512376961', digest: 'sha256:81a8d40cbd016be1b0039a04b0846f6df7e52fa0a64c4cd20cee27aa375d6d29' }),
  }),
  Object.freeze({
    runId: '51220306582',
    stageRunId: '51214234790',
    runtimeSha: '30e249b281964f9161642eb8a48771439248fe1c',
    packageTree: 'baeb917d27c1aa5061810d969894b26a437386cf',
    verifiedExportFiles: 1518,
    deployment: 'dpl_5iFHeosXqy3bTWSZ28jWWcTVDRj5',
    previousDeployment: 'dpl_5MS2Xuqy9p9XwCjNCw8H9gDCbymm',
    operationId: 'v2-closed-stage-30e249b2-20261223-01',
    seal: '249a8b4f26da94c48676fd0c7e9d29b362317c5a205c37cd59354588601d778c',
    shardSetDigest: '9baca2ad9da19fb3310389eeba942f0f9624ff22a9912c051733a94c11d04065',
    readerVersion: 1,
    expectedLivePids: 811,
    expectedHistoricalPids: 808,
    rollbackSafe: true,
    scope: 'PROTECTED_CLOSED_V2_RECOVERY_PROMOTE',
    stageArtifact: Object.freeze({ id: '17611724866', digest: 'sha256:05830f191de90e404b9c30c5bccf0c8db5130822f0da951b3ca1164a3fb799bd' }),
    reportArtifact: Object.freeze({ id: '17616570484', digest: 'sha256:74ec76208e60ad2019b99d885ae8f6f79a518a2f7de346dfbb8231ec67c284f2' }),
    claimArtifact: Object.freeze({ id: '17616385202', digest: 'sha256:800e1fb90a5deb3e287b734d270c638ae9f544a4f4b6ac43ff6eda534d38fa05' }),
  }),
  Object.freeze({
    runId: '51250791337',
    stageRunId: '51248519387',
    runtimeSha: '547b0862378866a0825783a3a9051c06b3e2d0a7',
    packageTree: '521ae9fef5e4c298e7821569a6f399dd7ebbe170',
    verifiedExportFiles: 1525,
    deployment: 'dpl_FhRVUJEaWxivPLj8h3PEFemCy3Di',
    previousDeployment: 'dpl_5iFHeosXqy3bTWSZ28jWWcTVDRj5',
    operationId: 'v2-closed-stage-547b0862-20261223-01',
    seal: 'f4fbe81d65e84a710cf615b5b6694489ec8a05dc21de0366eebc69fb5656d13f',
    shardSetDigest: '9baca2ad9da19fb3310389eeba942f0f9624ff22a9912c051733a94c11d04065',
    readerVersion: 1,
    expectedLivePids: 811,
    expectedHistoricalPids: 808,
    rollbackSafe: true,
    scope: 'PROTECTED_CLOSED_V2_RECOVERY_PROMOTE',
    stageArtifact: Object.freeze({ id: '17625704822', digest: 'sha256:9de9618b32c8f246ab8c801e768be203dfa9d887f7ce009d42ca348b3e90ab81' }),
    reportArtifact: Object.freeze({ id: '17628413258', digest: 'sha256:148c33e02f97e74f39f1da3d4014e5dc9e7133bae3ea2e924d9609532d565c53' }),
    claimArtifact: Object.freeze({ id: '17628950188', digest: 'sha256:55015106fa4734de2e985e2fb34bed01dbffa71edb515e40ba53b5482bd251f4' }),
  }),
  Object.freeze({
    runId: '51506440281',
    stageRunId: '51505476206',
    runtimeSha: '89ccc7c93b7ee39d7e671cf8413ee431ea0eb71c',
    packageTree: '27ec091fcad6f649de74fd39ae577dd888af77a3',
    verifiedExportFiles: 1527,
    deployment: 'dpl_CHLmUcSsikM2rkSZjHWfjRtjexqq',
    previousDeployment: 'dpl_FhRVUJEaWxivPLj8h3PEFemCy3Di',
    operationId: 'v2-closed-stage-89ccc7c9-20261224-01',
    seal: '7c857c3a56e47cf36a580685470b5e6c13104002005d86ed07f37fea8ce6a9d3',
    shardSetDigest: '9baca2ad9da19fb3310389eeba942f0f9624ff22a9912c051733a94c11d04065',
    readerVersion: 1,
    expectedLivePids: 808,
    expectedHistoricalPids: 808,
    rollbackSafe: true,
    scope: 'PROTECTED_CLOSED_V2_RECOVERY_PROMOTE',
    stageArtifact: Object.freeze({ id: '17733489948', digest: 'sha256:fe2d89eb376939a9771529423b7a8bb69cc271d564004bff61e93a265fe77262' }),
    reportArtifact: Object.freeze({ id: '17735661422', digest: 'sha256:3bcf4fde2bc5f59649bcccafcb5717c3ef1d2450b780c02290cf1a95eea69b20' }),
    claimArtifact: Object.freeze({ id: '17734463599', digest: 'sha256:d511afd084612feeb984a15e7df2b07712cf263ed2e3eb36fcf857f638819f75' }),
  }),
  Object.freeze({
    runId: '51694320351',
    stageRunId: '51581856524',
    runtimeSha: '9538c5064cea6863db40536cf97635d45e6d6d20',
    packageTree: 'feb8177148be725a73ddc7bc6195b3f933b4cb01',
    verifiedExportFiles: 1529,
    deployment: 'dpl_6kZQSefcaSMLDGKBLCUx6SyRzE1w',
    previousDeployment: 'dpl_CHLmUcSsikM2rkSZjHWfjRtjexqq',
    operationId: 'v2-closed-stage-9538c506-20261224-01',
    seal: 'c66165988f29e9755261a9ac217196970f345a2971cc496f43fd48ecb4c053fa',
    shardSetDigest: '9baca2ad9da19fb3310389eeba942f0f9624ff22a9912c051733a94c11d04065',
    readerVersion: 1,
    expectedLivePids: 808,
    expectedHistoricalPids: 808,
    rollbackSafe: true,
    scope: 'PROTECTED_CLOSED_V2_RECOVERY_PROMOTE',
    stageArtifact: Object.freeze({ id: '17767110786', digest: 'sha256:c4df506525e0a1a3af2e34962dd9db7a0168b933f867bce269441f2fa13461f9' }),
    reportArtifact: Object.freeze({ id: '17812536446', digest: 'sha256:ce9628d6d69dd22b31bbefa49f0f9293f23eee5aa609347841b74e7cb2beed13' }),
    claimArtifact: Object.freeze({ id: '17812073972', digest: 'sha256:374c68d02b5a55756a71b1542fdfe7a4712b6720b02a0d1d146c385330756520' }),
  }),
  Object.freeze({
    runId: '51865136237',
    stageRunId: '51864629629',
    runtimeSha: 'a6d9662c007d4caa2bd56070b185876bcc910333',
    packageTree: '4ccb65e251b30ce36e3b9a2e95317fb05f11485b',
    verifiedExportFiles: 1531,
    deployment: 'dpl_2jTmaADUfZAYyijySY9xFnu4nbQN',
    previousDeployment: 'dpl_6kZQSefcaSMLDGKBLCUx6SyRzE1w',
    operationId: 'v2-closed-stage-a6d9662c-20261225-01',
    seal: '665c2d7e10a9697704fcc2be00bd9ca6d114611380e2db5d909b32f1c81d96e9',
    shardSetDigest: '9baca2ad9da19fb3310389eeba942f0f9624ff22a9912c051733a94c11d04065',
    readerVersion: 1,
    expectedLivePids: 808,
    expectedHistoricalPids: 808,
    rollbackSafe: true,
    scope: 'PROTECTED_CLOSED_V2_RECOVERY_PROMOTE',
    stageArtifact: Object.freeze({ id: '17879630311', digest: 'sha256:6bdf2eb0fd325ab2e211b1003b68a787c1b31f8aa1a92f9121d66c48aa6ad318' }),
    reportArtifact: Object.freeze({ id: '17879283905', digest: 'sha256:c7c1629389e57b3e367e8bb78f205030aa5837b5d18b7aed037170bc9d2246f5' }),
    claimArtifact: Object.freeze({ id: '17878094846', digest: 'sha256:129fbb1f0762e912281c45ebe50d74496169e4c6855c417a10eb9a5f94af274c' }),
  }),
  Object.freeze({
    runId: '51890405195',
    stageRunId: '51887983609',
    runtimeSha: '797032b3b57d73c3e755c254b82770a5185c4e8f',
    packageTree: '40ddd033e6897d2cb3a94f3836e212c7cad1b83f',
    verifiedExportFiles: 1534,
    deployment: 'dpl_sJXNsDZXAhVeBCBdZQqh3TgRtwMK',
    previousDeployment: 'dpl_2jTmaADUfZAYyijySY9xFnu4nbQN',
    operationId: 'v2-closed-stage-797032b3-20261226-01',
    seal: '6cd058ad5aa17beeede7521f6e41990abef3cb73b9830ca730bfff52546a014e',
    shardSetDigest: '9baca2ad9da19fb3310389eeba942f0f9624ff22a9912c051733a94c11d04065',
    readerVersion: 1,
    expectedLivePids: 808,
    expectedHistoricalPids: 808,
    rollbackSafe: true,
    scope: 'PROTECTED_CLOSED_V2_RECOVERY_PROMOTE',
    stageArtifact: Object.freeze({ id: '17887733908', digest: 'sha256:c4a1f5c304e34cbd0e61660d1d12bc3697d7e2e626f0f61908f5ed83f98ca654' }),
    reportArtifact: Object.freeze({ id: '17889745745', digest: 'sha256:87a14ef144d2b9b86263ba927d28261aeb85d07bb701bf7e888f06e51fd38c3e' }),
    claimArtifact: Object.freeze({ id: '17889486309', digest: 'sha256:d7d074d471ae875e3f6fe6d7e0903638eebce601d3fc293aba315a92effecb36' }),
  }),
  Object.freeze({
    runId: '51897423187',
    stageRunId: '51897066674',
    runtimeSha: 'a683cee5398ffcee59e78296498c9a08eef0c0a0',
    packageTree: '2263ab0393ea1e06ffc09deccdb9f364a29e1c52',
    verifiedExportFiles: 1537,
    deployment: 'dpl_HYBgTRFEZcjmnc3Pm9sLMfpYD6WC',
    previousDeployment: 'dpl_sJXNsDZXAhVeBCBdZQqh3TgRtwMK',
    operationId: 'v2-closed-stage-a683cee5-20261226-01',
    seal: 'b43c94e8517440b19273e939b9c732b3446305e8baa83c5a47527aa87ff1aa9d',
    shardSetDigest: '9baca2ad9da19fb3310389eeba942f0f9624ff22a9912c051733a94c11d04065',
    readerVersion: 1,
    expectedLivePids: 808,
    expectedHistoricalPids: 808,
    rollbackSafe: true,
    scope: 'PROTECTED_CLOSED_V2_RECOVERY_PROMOTE',
    stageArtifact: Object.freeze({ id: '17891094543', digest: 'sha256:41440fc5bf39ee3eb099c98b50c709350fbf7bc94fb051f6c723044e059690c4' }),
    reportArtifact: Object.freeze({ id: '17891868905', digest: 'sha256:701b770dc70b9c7c9419381f4f33061e5f2f42c8b14df67f07e4f59e29ba9a00' }),
    claimArtifact: Object.freeze({ id: '17892386169', digest: 'sha256:0fc5801fffd36401b701847cfcdbf178cc7375c8afdedd6f30e5e3c5e4f50130' }),
  }),
  Object.freeze({
    runId: '52027922389',
    stageRunId: '52027632303',
    runtimeSha: '2bee7f568a45e67237c6c50b2b426a69a430e1f6',
    packageTree: 'f1ad6d6ed76ad14c0b2a57a734dd671eaa8af393',
    verifiedExportFiles: 1537,
    deployment: 'dpl_DqPTbKz3NbfCXa45wpVk2KqngTHu',
    previousDeployment: 'dpl_HYBgTRFEZcjmnc3Pm9sLMfpYD6WC',
    operationId: 'v2-closed-stage-2bee7f56-20261226-01',
    seal: '216466d5bf74e0532637e41bd99741e43bbcf071a8cd4c68b63c3ad6cac338aa',
    shardSetDigest: '9baca2ad9da19fb3310389eeba942f0f9624ff22a9912c051733a94c11d04065',
    readerVersion: 1,
    expectedLivePids: 808,
    expectedHistoricalPids: 808,
    rollbackSafe: true,
    scope: 'PROTECTED_CLOSED_V2_RECOVERY_PROMOTE',
    stageArtifact: Object.freeze({ id: '17942588313', digest: 'sha256:ca126a59b54bf9b85f63b20cd1d100bbf3635e80248c9b6b82c86cc990a2b30e' }),
    reportArtifact: Object.freeze({ id: '17943605884', digest: 'sha256:5fca8d0d64fb7c790a4f9bebb7dd89daf9acd07549074da1fa675d9188279849' }),
    claimArtifact: Object.freeze({ id: '17942178718', digest: 'sha256:49309f706b55d0a3a2fb8a1fb36d4da6e8ee721da698586f8ca7373458e30bc3' }),
  }),
  Object.freeze({
    runId: '52046899826',
    stageRunId: '52046374732',
    runtimeSha: '817852efbb0be360a42b7be23cfac4ef7855fd60',
    packageTree: '8d80fe59b54076a83ccdf5dd740f1208294f1540',
    verifiedExportFiles: 1540,
    deployment: 'dpl_9MLxv7rVZmv1LcYDtwitLHzUMbtk',
    previousDeployment: 'dpl_DqPTbKz3NbfCXa45wpVk2KqngTHu',
    operationId: 'v2-closed-stage-817852ef-20261227-01',
    seal: '44ac2266584653da1a5476864621d2d77518eda6ea84ae1974a672213a0a7910',
    shardSetDigest: '9baca2ad9da19fb3310389eeba942f0f9624ff22a9912c051733a94c11d04065',
    readerVersion: 1,
    expectedLivePids: 808,
    expectedHistoricalPids: 808,
    rollbackSafe: true,
    scope: 'PROTECTED_CLOSED_V2_RECOVERY_PROMOTE',
    stageArtifact: Object.freeze({ id: '17950791803', digest: 'sha256:5332998313ff4eb0fa9c670a5d09eba760e319ab0ed0bd4cbd8d2be81a9b71b0' }),
    reportArtifact: Object.freeze({ id: '17950094302', digest: 'sha256:fdff9c91f664c678d9a94e5e10034f0a05e8ba7d70f18a70c45c996abe22f0d2' }),
    claimArtifact: Object.freeze({ id: '17951070748', digest: 'sha256:fd136d3dba5f01d3987553c3c5c76f96c817d488d9d8621b75c2ec75a98a5fb9' }),
  }),
]);

const PROTECTED_RECOVERY_BASELINE = PROTECTED_RECOVERY_BASELINES[43];

function findProtectedRecoveryBaseline(deploymentId) {
  return PROTECTED_RECOVERY_BASELINES.find(entry => entry.deployment === deploymentId) || null;
}

function isBaselineChainAnchoredToState(baseline, stateDeployment) {
  if (!baseline || !stateDeployment) return false;
  if (baseline.deployment === stateDeployment || baseline.previousDeployment === stateDeployment) return true;
  const visited = new Set([baseline.deployment]);
  let cursor = baseline;
  while (cursor?.previousDeployment) {
    if (cursor.previousDeployment === stateDeployment) return true;
    if (visited.has(cursor.previousDeployment)) break;
    visited.add(cursor.previousDeployment);
    cursor = findProtectedRecoveryBaseline(cursor.previousDeployment);
  }
  return false;
}


function gh(...args) {
  return execFileSync('gh', args, { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 8 * 1024 * 1024 });
}

function get(path) {
  return JSON.parse(gh('api', 'repos/' + REPO + '/' + path));
}

function promotionClaimName(stageRunId) {
  assert.match(stageRunId || '', RUN_ID, 'RECOVERY_STAGE_RUN_REQUIRED');
  return 'closed-v2-promotion-' + stageRunId;
}

function assertPromotionClaims(list, expected = null) {
  assert.ok(Array.isArray(list?.artifacts) && list.total_count === list.artifacts.length, 'RECOVERY_PROMOTION_CLAIMS_UNVERIFIED');
  if (!expected) {
    assert.equal(list.artifacts.length, 0, 'RECOVERY_STAGE_ALREADY_CONSUMED');
    return;
  }
  assert.equal(list.artifacts.length, 1, 'RECOVERY_PROMOTION_CLAIM_NOT_UNIQUE');
  const [claim] = list.artifacts;
  assert.ok(String(claim.id) === expected.artifactId && claim.name === promotionClaimName(expected.stageRunId) &&
    claim.expired === false && String(claim.workflow_run?.id) === expected.runId &&
    claim.workflow_run.head_branch === BRANCH && claim.workflow_run.head_sha === expected.runtimeSha,
  'RECOVERY_PROMOTION_CLAIM_MISMATCH');
}

function promotionClaims(stageRunId) {
  return get('actions/artifacts?per_page=100&name=' + promotionClaimName(stageRunId));
}

function verifyPromotionClaim(env) {
  const stageRunId = env.INPUT_RECOVERY_STAGE_RUN_ID;
  assert.match(env.RECOVERY_PROMOTION_CLAIM_ID || '', RUN_ID, 'RECOVERY_PROMOTION_CLAIM_REQUIRED');
  assert.match(env.GITHUB_RUN_ID || '', RUN_ID, 'RECOVERY_PROMOTION_RUN_REQUIRED');
  assertPromotionClaims(promotionClaims(stageRunId), { stageRunId, artifactId: env.RECOVERY_PROMOTION_CLAIM_ID,
    runId: env.GITHUB_RUN_ID, runtimeSha: env.INPUT_RUNTIME });
}

function readRecoveryArtifact(runId, runtimeSha, name, entry, pin, kind) {
  const scope = 'RECOVERY_' + kind;
  assert.match(runId || '', RUN_ID, 'RECOVERY_STAGE_RUN_REQUIRED');
  const run = get('actions/runs/' + runId);
  assert.ok(String(run.id) === runId && run.repository?.full_name === REPO &&
    run.head_sha === runtimeSha && run.head_branch === BRANCH &&
    run.path === '.github/workflows/vdsen-numeric-pilot.yml' && run.event === 'workflow_dispatch' &&
    run.status === 'completed' && run.conclusion === 'success' && run.run_attempt === 1, scope + '_RUN_UNVERIFIED');
  const list = get('actions/runs/' + runId + '/artifacts?name=' + name);
  assert.ok(list.total_count === 1 && list.artifacts?.length === 1, scope + '_ARTIFACT_NOT_UNIQUE');
  const [artifact] = list.artifacts;
  assert.ok(artifact.name === name && artifact.expired === false && RUN_ID.test(String(artifact.id)) &&
    String(artifact.workflow_run?.id) === runId && artifact.workflow_run.head_sha === runtimeSha &&
    artifact.workflow_run.head_branch === BRANCH && /^sha256:[a-f0-9]{64}$/.test(artifact.digest || '') &&
    (!pin || (String(artifact.id) === pin.id && artifact.digest === pin.digest)),
  scope + '_ARTIFACT_UNVERIFIED');
  const zip = gh('api', 'repos/' + REPO + '/actions/artifacts/' + artifact.id + '/zip');
  assert.equal('sha256:' + createHash('sha256').update(zip).digest('hex'), artifact.digest, scope + '_ARTIFACT_DIGEST_MISMATCH');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdsen-recovery-evidence-'));
  try {
    const zipPath = path.join(dir, 'evidence.zip');
    fs.writeFileSync(zipPath, zip);
    const [extractor, args] = process.platform === 'win32'
      ? ['tar.exe', ['-xOf', zipPath, entry]]
      : ['unzip', ['-p', zipPath, entry]];
    const json = execFileSync(extractor, args, { maxBuffer: 256 * 1024 });
    return JSON.parse(json);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function readStageEvidence(runId, runtimeSha, pin) {
  return readRecoveryArtifact(runId, runtimeSha, 'numeric-pilot-evidence-' + runId, 'fleet-runtime-prep.json', pin, 'STAGE');
}

// Validates historical provenance only. Protected callers still have to
// verify the alias, READY deployment metadata, and fresh Numeric Guard state.
function verifyProtectedRecoveryBaseline({ stage, claim, report, gitTree, expected = PROTECTED_RECOVERY_BASELINE }) {
  assert.equal(gitTree, expected.packageTree, 'RECOVERY_BASELINE_TREE_MISMATCH');
  assert.ok(stage?.schema === 'vdsen-fleet-recovery-stage-v1' && stage.status === 'STAGED_NOT_PROMOTED' &&
    stage.recoveryMode === 'CLOSED_V2' && stage.runtimeSha === expected.runtimeSha &&
    stage.operationId === expected.operationId && stage.packageTree === expected.packageTree &&
    stage.verifiedExportFiles === expected.verifiedExportFiles && stage.stagedId === expected.deployment &&
    stage.baselineDeployment === expected.previousDeployment && stage.expectedLive === expected.previousDeployment &&
    stage.digest === expected.seal, 'RECOVERY_BASELINE_STAGE_MISMATCH');
  assert.deepEqual(claim, { stageRunId: expected.stageRunId, runtimeSha: expected.runtimeSha,
    operationId: expected.operationId, stagedId: expected.deployment }, 'RECOVERY_BASELINE_CLAIM_MISMATCH');
  assert.ok(report?.schema === 'vdsen-fleet-runtime-prep-v1' && report.status === 'FLEET_RUNTIME_READY_FENCES_CLOSED' &&
    report.recoveryMode === 'CLOSED_V2' && report.runtimeSha === expected.runtimeSha && report.packageTree === expected.packageTree &&
    report.verifiedExportFiles === expected.verifiedExportFiles && report.recoveryStageRunId === expected.stageRunId &&
    report.operationId === expected.operationId && report.fleetDeployment === expected.deployment &&
    report.baselineDeployment === expected.previousDeployment && report.verifiedPublicPaths === 46,
  'RECOVERY_BASELINE_PROMOTION_MISMATCH');
  const att = report.attestation;
  assert.ok(att?.attested === true && att.deploymentId === expected.deployment && att.runtimeSha === expected.runtimeSha &&
    att.alias === 'vdsen-ecosistema.vercel.app' && att.recoverySeal === expected.seal, 'RECOVERY_BASELINE_ATTESTATION_MISMATCH');
  const shards = Array.isArray(att.envNames)
    ? att.envNames.filter(name => typeof name === 'string' && /^VDSEN_NUMERIC_COHORT_\d+$/.test(name)).sort() : [];
  const cohortIds = ['cohort-01', 'cohort-02', 'cohort-03'];
  const cohorts = stage.attestedCohorts;
  assert.ok(stage.shardCount === 5 && isDeepStrictEqual(shards, [1, 2, 3, 4, 5].map(index => 'VDSEN_NUMERIC_COHORT_' + index)) && Array.isArray(cohorts) &&
    isDeepStrictEqual(cohorts.map(co => co.cohortId), cohortIds) &&
    isDeepStrictEqual(cohorts.map(co => co.windowCount), [9, 10, 5]) &&
    cohorts.every(co => /^[a-f0-9]{64}$/.test(co.shardSetDigest) && /^[a-f0-9]{64}$/.test(co.windowsDigest)) &&
    isDeepStrictEqual(cohorts, att.attestedCohorts) && isDeepStrictEqual(cohorts, report.cohorts) &&
    stage.clientCount === 24 && report.rosterSummary?.eligibleCount === 24 && report.rosterSummary.cohortCount === 3 &&
    (stage.pidCount === (expected.expectedLivePids ?? 803) || stage.pidCount === (expected.expectedHistoricalPids ?? 803)) &&
    (report.rosterSummary.totalEligiblePids === (expected.expectedLivePids ?? 803) || report.rosterSummary.totalEligiblePids === (expected.expectedHistoricalPids ?? 803)), 'RECOVERY_BASELINE_SHARDS_MISMATCH');
  return { status: 'VERIFIED_CLOSED_V2_PROVENANCE', ...expected, attestedCohorts: structuredClone(cohorts) };
}

function readProtectedRecoveryBaseline(expected = PROTECTED_RECOVERY_BASELINE) {
  assertPromotionClaims(promotionClaims(expected.stageRunId), { stageRunId: expected.stageRunId,
    artifactId: expected.claimArtifact.id, runId: expected.runId, runtimeSha: expected.runtimeSha });
  const stage = readStageEvidence(expected.stageRunId, expected.runtimeSha, expected.stageArtifact);
  const claim = readRecoveryArtifact(expected.runId, expected.runtimeSha, promotionClaimName(expected.stageRunId),
    'closed-v2-promotion.json', expected.claimArtifact, 'PROMOTION_CLAIM');
  const report = readRecoveryArtifact(expected.runId, expected.runtimeSha, 'numeric-pilot-evidence-' + expected.runId,
    'fleet-runtime-prep.json', expected.reportArtifact, 'PROMOTION');
  const gitTree = execFileSync('git', ['rev-parse', expected.runtimeSha + '^{tree}'], { encoding: 'utf8' }).trim();
  return verifyProtectedRecoveryBaseline({ stage, claim, report, gitTree });
}

function preparePromotionClaim(env) {
  const stageRunId = env.INPUT_RECOVERY_STAGE_RUN_ID;
  const runtimeSha = env.INPUT_RUNTIME;
  const evidence = readStageEvidence(stageRunId, runtimeSha);
  assert.ok(evidence.schema === 'vdsen-fleet-recovery-stage-v1' && evidence.recoveryMode === 'CLOSED_V2' &&
    evidence.status === 'STAGED_NOT_PROMOTED' && evidence.stagedId === env.INPUT_DEPLOYMENT &&
    evidence.operationId === env.INPUT_OPERATION && evidence.runtimeSha === runtimeSha,
  'RECOVERY_STAGE_EVIDENCE_MISMATCH');
  assertPromotionClaims(promotionClaims(stageRunId));
  fs.writeFileSync(path.join(env.RUNNER_TEMP, 'closed-v2-promotion.json'), JSON.stringify({
    stageRunId, runtimeSha, operationId: evidence.operationId, stagedId: evidence.stagedId,
  }), { flag: 'wx' });
}

module.exports = { assertPromotionClaims, preparePromotionClaim, readStageEvidence, verifyPromotionClaim,
  verifyProtectedRecoveryBaseline, readProtectedRecoveryBaseline, findProtectedRecoveryBaseline,
  isBaselineChainAnchoredToState, PROTECTED_RECOVERY_BASELINE, PROTECTED_RECOVERY_BASELINES };
