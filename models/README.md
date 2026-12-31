# 3D 真人角色與影片動捕（Video-to-Mocap）匯入指南

這個資料夾已**預設內建**兩位標準蒙皮人形選手與 7 個官方動捕步法片段，遊戲開啟即自動載入：
- `athlete_male.glb`（預設玩家）、`athlete_female.glb`（預設 AI 對手）
- `anim/idle.glb`, `anim/run_fwd.glb`, `anim/run_back.glb`, `anim/strafe_left.glb`, `anim/strafe_right.glb`, `anim/crouch_left.glb`, `anim/crouch_right.glb`

> **授權提醒**：以上內建模型與動作來自 [Ready Player Me Animation Library](https://github.com/readyplayerme/animation-library)，依其 **Ready Player Me Animation Library License** 條款，該動作庫**僅限搭配 Ready Player Me 虛擬人偶使用**，且不得單獨轉散布或轉售該動作檔案。

遊戲內也支援**透過右上角「模型 / 動捕」面板上傳自訂本機 `.glb` 檔案**，不需要改任何程式碼！

---

## 三步驟升級成「蒙皮真人＋步法動捕混成樹（Route 2）」

### Step 1：準備標準蒙皮人形角色與動捕短片
- **外觀角色**：推薦從 **Mixamo** 或 **Ready Player Me** 免費下載標準人形 `.glb`（T-Pose / A-Pose 最佳）。
- **參考影片**：我們已經把你的 15 支教學參考片放在專案 `clips/` 資料夾，建議優先轉換：
  - **步法混成樹槽位（自動循環 + 0.14s 交叉淡入，上下半身分層）**：
    - `idle`（待機準備）
    - `approach_forward`（右腳領先墊步上網 — `clips/02_fh_front_full.mp4`）
    - `chasse_right` / `chasse_left`（左右併步）
    - `rear_fh` / `rear_bh`（後場側身退步 — `clips/06_rear_fh_scissor.mp4` / `clips/07_rear_bh_rth.mp4`）
    - `lunge_brake`（上網煞車箭步 — `clips/05_lunge_closeup.mp4`）
  - **揮拍球路（單次播放並對齊擊球幀%）**：
    - `fh_clear`、`fh_jump_smash`、`fh_net`、`bh_clear`

### Step 2：用 AI 影片動捕工具轉出 `.glb` 骨架動畫
- **Rokoko Video** / **Plask (plask.ai)** / **DeepMotion (Animate 3D)**：上傳 3–8 秒單人清晰片段（建議開啟 Hand Tracking 與 Foot Locking），匯出 `.glb` 動畫檔。
- 若動畫命名包含 `idle`、`approach` / `forward` / `run`、`chasse_r` / `strafe_r`、`chasse_l` / `strafe_l`、`rear_fh` / `retreat`、`rear_bh`、`lunge`，匯入時會**自動對應綁定**到步法混成樹！

### Step 3：匯入遊戲並綁定
1. 點擊右上角 **「模型 / 動捕」** 按鈕。
2. 在 **「1. 3D 角色模型 (.glb)」** 選擇角色 `.glb`（自動縮放至 `1.78m` 並自動掛載八角柄羽球拍；朝向反了按「翻轉朝向」）。
3. 在 **「2. 動捕動畫片段」** 匯入 `.glb` 動畫並綁定球路擊球幀%；在 **「3. 步法動捕混成樹」** 手動微調各步法槽位綁定。
4. 步法啟用後，下半身會由真人 `.glb` 動捕循環驅動並平滑 crossfade，**上半身仍即時疊加握拍轉換、鎖骨連動與揮拍動作**！

---

## 支援的骨骼命名規範（自動對應）
`src/character/GlbHumanoidRig.ts` 的 `mapHumanoidBones()` 支援：
- **Mixamo**（`mixamorig:Hips`, `mixamorigRightShoulder`, `mixamorigRightForeArm` ...）
- **Ready Player Me / Unity Humanoid**（`Hips`, `RightShoulder`, `RightUpperArm`, `RightLowerArm`, `RightHand` ...）
- **Rokoko / Plask / DeepMotion**（`right_upper_arm`, `r_forearm`, `r_hand` ...）
- **VRM / Blender Rigify**（標準人形骨名）
