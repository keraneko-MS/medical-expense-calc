/**
 * ===================================================
 * 家族向け高額療養費サポートツール — メインロジック
 * ===================================================
 *
 * 根拠：
 *   - 厚生労働省「高額療養費制度を利用される皆さまへ」
 *   - 全国健康保険協会（協会けんぽ）公式サイト
 *
 * ※ 本ツールの計算結果はあくまで目安であり、
 *   実際の支給額とは異なる場合があります。
 */

// ============================================================
// グローバル状態管理
// ============================================================
const state = {
  currentStep: 1,
  familyMembers: [],      // { id, name, age, insuranceType }
  annualIncome: 0,         // 万円単位
  taxExempt: false,        // 住民税非課税世帯
  targetYear: 2025,
  expenses: {},            // { "YYYY-MM": { memberId: amount } }
  selectedMonth: null,     // "1" ~ "12"
  memberIdCounter: 0,
};

// ============================================================
// 定数：高額療養費制度のルール
// ============================================================

/**
 * 【70歳未満】所得区分と自己負担限度額
 *
 * 区分ア：年収約1,160万円～（標準報酬月額83万円以上）
 * 区分イ：年収約770万～1,160万円（標準報酬月額53万～79万円）
 * 区分ウ：年収約370万～770万円（標準報酬月額28万～50万円）
 * 区分エ：年収～約370万円（標準報酬月額26万円以下）
 * 区分オ：住民税非課税者等
 *
 * 自己負担限度額の計算式：
 *   固定額 + (総医療費 − 基準額) × 1%
 *   ※ 区分エ・オは固定額のみ
 */
const LIMIT_TABLE_UNDER_70 = [
  {
    category: 'ア',
    label: '区分ア（年収約1,160万円〜）',
    incomeMin: 1160, // 万円
    baseAmount: 252600,
    threshold: 842000,
    percentage: 0.01,
    multipleLimit: 140100,
  },
  {
    category: 'イ',
    label: '区分イ（年収約770万〜1,160万円）',
    incomeMin: 770,
    baseAmount: 167400,
    threshold: 558000,
    percentage: 0.01,
    multipleLimit: 93000,
  },
  {
    category: 'ウ',
    label: '区分ウ（年収約370万〜770万円）',
    incomeMin: 370,
    baseAmount: 80100,
    threshold: 267000,
    percentage: 0.01,
    multipleLimit: 44400,
  },
  {
    category: 'エ',
    label: '区分エ（年収〜約370万円）',
    incomeMin: 0,
    baseAmount: 57600,
    threshold: null,      // 固定額
    percentage: 0,
    multipleLimit: 44400,
  },
];

// 住民税非課税世帯（区分オ）
const LIMIT_TAX_EXEMPT = {
  category: 'オ',
  label: '区分オ（住民税非課税）',
  baseAmount: 35400,
  threshold: null,
  percentage: 0,
  multipleLimit: 24600,
};

/**
 * 【70歳以上】所得区分と自己負担限度額
 *
 * 現役並みⅢ：年収約1,160万円～
 * 現役並みⅡ：年収約770万～1,160万円
 * 現役並みⅠ：年収約370万～770万円
 * 一般      ：年収約156万～370万円
 * 低所得Ⅱ  ：住民税非課税世帯
 * 低所得Ⅰ  ：住民税非課税世帯（所得がより低い方）
 */
const LIMIT_TABLE_OVER_70 = [
  {
    category: '現役並みⅢ',
    label: '現役並みⅢ（年収約1,160万円〜）',
    incomeMin: 1160,
    outpatientLimit: null,  // 外来特例なし
    householdBase: 252600,
    householdThreshold: 842000,
    householdPercentage: 0.01,
    multipleLimit: 140100,
  },
  {
    category: '現役並みⅡ',
    label: '現役並みⅡ（年収約770万〜1,160万円）',
    incomeMin: 770,
    outpatientLimit: null,
    householdBase: 167400,
    householdThreshold: 558000,
    householdPercentage: 0.01,
    multipleLimit: 93000,
  },
  {
    category: '現役並みⅠ',
    label: '現役並みⅠ（年収約370万〜770万円）',
    incomeMin: 370,
    outpatientLimit: null,
    householdBase: 80100,
    householdThreshold: 267000,
    householdPercentage: 0.01,
    multipleLimit: 44400,
  },
  {
    category: '一般',
    label: '一般（年収約156万〜370万円）',
    incomeMin: 0,
    outpatientLimit: 18000,      // 外来個人限度額：18,000円
    outpatientAnnualCap: 144000, // 年間上限：144,000円
    householdBase: 57600,
    householdThreshold: null,
    householdPercentage: 0,
    multipleLimit: 44400,
  },
];

// 70歳以上 住民税非課税（低所得Ⅱ / Ⅰ）
const LIMIT_OVER_70_LOW_INCOME_II = {
  category: '低所得Ⅱ',
  label: '低所得Ⅱ（住民税非課税）',
  outpatientLimit: 8000,
  householdBase: 24600,
  householdThreshold: null,
  householdPercentage: 0,
  multipleLimit: null,
};

const LIMIT_OVER_70_LOW_INCOME_I = {
  category: '低所得Ⅰ',
  label: '低所得Ⅰ（住民税非課税・所得低）',
  outpatientLimit: 8000,
  householdBase: 15000,
  householdThreshold: null,
  householdPercentage: 0,
  multipleLimit: null,
};

/**
 * 合算ルール：
 * - 70歳未満の自己負担額は 21,000円以上のもののみ合算対象
 * - 70歳以上は金額にかかわらず全て合算可能
 */
const AGGREGATION_THRESHOLD_UNDER_70 = 21000;

/**
 * 支給時期の目安：
 * - 診療月から約3ヶ月後（レセプト審査期間のため）
 */
const PAYMENT_DELAY_MONTHS = 3;

// 保険種別の選択肢
const INSURANCE_TYPES = [
  { value: 'kyokai', label: '協会けんぽ' },
  { value: 'kumiai', label: '組合健保' },
  { value: 'kokuho', label: '国民健康保険（国保）' },
  { value: 'kouki',  label: '後期高齢者医療' },
];

// 月の表示名
const MONTH_NAMES = [
  '1月', '2月', '3月', '4月', '5月', '6月',
  '7月', '8月', '9月', '10月', '11月', '12月',
];

// ============================================================
// 初期化
// ============================================================
document.addEventListener('DOMContentLoaded', () => {
  // 初期家族メンバーを2人追加
  addFamilyMember('本人', 35, 'kyokai');
  addFamilyMember('配偶者', 33, 'kyokai');

  // 月選択ボタンを生成
  renderMonthSelector();

  // イベントリスナー登録
  setupEventListeners();
});

// ============================================================
// イベントリスナー設定
// ============================================================
function setupEventListeners() {
  // 家族追加ボタン
  document.getElementById('addMemberBtn').addEventListener('click', () => {
    addFamilyMember('', 0, 'kyokai');
  });

  // ステップ移動ボタン
  document.getElementById('toStep2').addEventListener('click', () => {
    if (validateStep1()) goToStep(2);
  });
  document.getElementById('backToStep1').addEventListener('click', () => goToStep(1));
  document.getElementById('toStep3').addEventListener('click', () => {
    if (validateStep2()) goToStep(3);
  });
  document.getElementById('backToStep2').addEventListener('click', () => goToStep(2));
  document.getElementById('toStep4').addEventListener('click', () => {
    saveCurrentMonthExpenses();
    if (validateStep3()) {
      calculateAndShowResults();
      goToStep(4);
    }
  });
  document.getElementById('backToStep3').addEventListener('click', () => goToStep(3));
  document.getElementById('resetAll').addEventListener('click', () => {
    if (confirm('入力内容をすべてリセットしますか？')) {
      location.reload();
    }
  });

  // ステップインジケーターのクリック
  document.querySelectorAll('.step-indicator__circle').forEach(circle => {
    circle.addEventListener('click', () => {
      const step = parseInt(circle.dataset.step);
      if (step < state.currentStep) goToStep(step);
    });
  });

  // 年の変更
  document.getElementById('targetYear').addEventListener('change', (e) => {
    state.targetYear = parseInt(e.target.value) || 2025;
  });
}

// ============================================================
// ステップ制御
// ============================================================
function goToStep(step) {
  // 現在のステップのデータを保存
  if (state.currentStep === 1) saveFamilyMembers();
  if (state.currentStep === 2) saveIncomeData();
  if (state.currentStep === 3) saveCurrentMonthExpenses();

  // ステップパネルの表示切替
  document.querySelectorAll('.step-panel').forEach(panel => {
    panel.classList.remove('active');
  });
  document.getElementById(`step${step}`).classList.add('active');

  // ステップインジケーター更新
  for (let i = 1; i <= 4; i++) {
    const circle = document.getElementById(`stepCircle${i}`);
    circle.classList.remove('active', 'completed');
    if (i < step) circle.classList.add('completed');
    else if (i === step) circle.classList.add('active');

    if (i < 4) {
      const line = document.getElementById(`stepLine${i}`);
      line.classList.toggle('completed', i < step);
    }
  }

  state.currentStep = step;

  // Step3に来たとき医療費入力エリアを更新
  if (step === 3) {
    renderMonthSelector();
    if (state.selectedMonth) {
      renderExpenseInputs(state.selectedMonth);
    }
  }

  // 画面トップにスクロール
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// ============================================================
// Step 1: 家族構成管理
// ============================================================

/**
 * 家族メンバーを追加する
 * @param {string} name - 名前（任意）
 * @param {number} age - 年齢
 * @param {string} insuranceType - 保険種別
 */
function addFamilyMember(name, age, insuranceType) {
  const id = ++state.memberIdCounter;
  state.familyMembers.push({ id, name, age, insuranceType });
  renderFamilyMember({ id, name, age, insuranceType });
}

/**
 * 家族メンバーのカードをレンダリング
 */
function renderFamilyMember(member) {
  const container = document.getElementById('familyMembers');

  const card = document.createElement('div');
  card.className = 'member-card';
  card.id = `member-${member.id}`;
  card.innerHTML = `
    <div class="member-card__header">
      <span class="member-card__label">家族 ${member.id}</span>
      ${state.familyMembers.length > 1
        ? `<button type="button" class="member-card__remove" data-id="${member.id}" title="削除">✕</button>`
        : ''}
    </div>
    <div class="form-row form-row--three">
      <div class="form-group">
        <label class="form-group__label">名前（任意）</label>
        <input type="text" class="form-group__input member-name"
               data-id="${member.id}" value="${member.name}" placeholder="例：太郎">
      </div>
      <div class="form-group">
        <label class="form-group__label">年齢 *</label>
        <input type="number" class="form-group__input member-age"
               data-id="${member.id}" value="${member.age || ''}" placeholder="例：35" min="0" max="120">
      </div>
      <div class="form-group">
        <label class="form-group__label">保険種別 *</label>
        <select class="form-group__select member-insurance" data-id="${member.id}">
          ${INSURANCE_TYPES.map(t =>
            `<option value="${t.value}" ${t.value === member.insuranceType ? 'selected' : ''}>${t.label}</option>`
          ).join('')}
        </select>
      </div>
    </div>
  `;

  container.appendChild(card);

  // 削除ボタンのイベント
  const removeBtn = card.querySelector('.member-card__remove');
  if (removeBtn) {
    removeBtn.addEventListener('click', () => {
      removeFamilyMember(member.id);
    });
  }
}

/**
 * 家族メンバーを削除する
 */
function removeFamilyMember(id) {
  state.familyMembers = state.familyMembers.filter(m => m.id !== id);
  const card = document.getElementById(`member-${id}`);
  if (card) {
    card.style.opacity = '0';
    card.style.transform = 'translateY(-10px)';
    setTimeout(() => card.remove(), 200);
  }
}

/**
 * 家族メンバーのデータをDOMから取得して保存
 */
function saveFamilyMembers() {
  document.querySelectorAll('.member-name').forEach(input => {
    const id = parseInt(input.dataset.id);
    const member = state.familyMembers.find(m => m.id === id);
    if (member) member.name = input.value.trim();
  });
  document.querySelectorAll('.member-age').forEach(input => {
    const id = parseInt(input.dataset.id);
    const member = state.familyMembers.find(m => m.id === id);
    if (member) member.age = parseInt(input.value) || 0;
  });
  document.querySelectorAll('.member-insurance').forEach(select => {
    const id = parseInt(select.dataset.id);
    const member = state.familyMembers.find(m => m.id === id);
    if (member) member.insuranceType = select.value;
  });
}

/**
 * Step 1のバリデーション
 */
function validateStep1() {
  saveFamilyMembers();
  if (state.familyMembers.length === 0) {
    alert('家族を1人以上追加してください。');
    return false;
  }
  for (const member of state.familyMembers) {
    if (member.age <= 0 || isNaN(member.age)) {
      alert(`家族 ${member.id} の年齢を正しく入力してください。`);
      return false;
    }
  }
  return true;
}

// ============================================================
// Step 2: 世帯年収
// ============================================================
function saveIncomeData() {
  state.annualIncome = parseInt(document.getElementById('annualIncome').value) || 0;
  state.taxExempt = document.getElementById('taxExempt').checked;
}

function validateStep2() {
  saveIncomeData();
  if (state.annualIncome <= 0 && !state.taxExempt) {
    alert('世帯年収を入力してください（住民税非課税世帯の場合はチェックを入れてください）。');
    return false;
  }
  return true;
}

// ============================================================
// Step 3: 月別医療費入力
// ============================================================

/**
 * 月選択ボタンの描画
 */
function renderMonthSelector() {
  const container = document.getElementById('monthSelector');
  container.innerHTML = '';

  for (let m = 1; m <= 12; m++) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'month-selector__btn';
    btn.textContent = MONTH_NAMES[m - 1];
    btn.dataset.month = m;

    // データがある月を表示
    const key = `${state.targetYear}-${String(m).padStart(2, '0')}`;
    if (state.expenses[key] && hasExpenseData(state.expenses[key])) {
      btn.classList.add('has-data');
    }

    if (state.selectedMonth === String(m)) {
      btn.classList.add('active');
    }

    btn.addEventListener('click', () => {
      // 現在の月のデータを保存
      if (state.selectedMonth) saveCurrentMonthExpenses();

      state.selectedMonth = String(m);
      renderMonthSelector(); // 再描画でactiveクラス更新
      renderExpenseInputs(String(m));
    });

    container.appendChild(btn);
  }
}

/**
 * 特定の月の医療費データが存在するか
 */
function hasExpenseData(data) {
  return Object.values(data).some(v => v > 0);
}

/**
 * 指定月の医療費入力フォームを表示
 */
function renderExpenseInputs(month) {
  const container = document.getElementById('monthExpenseArea');
  const key = `${state.targetYear}-${String(month).padStart(2, '0')}`;
  const existingData = state.expenses[key] || {};

  let html = `<div style="margin-top:16px;">`;
  html += `<h3 style="font-size:0.95rem;font-weight:600;color:var(--accent-primary);margin-bottom:12px;">
    📅 ${state.targetYear}年${MONTH_NAMES[parseInt(month) - 1]}の医療費
  </h3>`;

  for (const member of state.familyMembers) {
    const displayName = member.name || `家族 ${member.id}`;
    const value = existingData[member.id] || '';
    html += `
      <div class="expense-input">
        <span class="expense-input__name">${escapeHtml(displayName)}（${member.age}歳）</span>
        <div class="expense-input__field">
          <input type="number" data-member-id="${member.id}" data-month="${key}"
                 class="expense-field" value="${value}" placeholder="0" min="0" step="1">
          <span>円</span>
        </div>
      </div>
    `;
  }

  html += `<p class="form-group__hint" style="margin-top:8px;">
    ※ 病院・薬局の窓口で実際に支払った自己負担額を入力してください（保険適用分の自己負担額）。
  </p>`;
  html += `</div>`;

  container.innerHTML = html;
}

/**
 * 現在選択中の月の医療費をstateに保存
 */
function saveCurrentMonthExpenses() {
  if (!state.selectedMonth) return;

  const key = `${state.targetYear}-${String(state.selectedMonth).padStart(2, '0')}`;
  if (!state.expenses[key]) state.expenses[key] = {};

  document.querySelectorAll('.expense-field').forEach(input => {
    const memberId = parseInt(input.dataset.memberId);
    const value = parseInt(input.value) || 0;
    state.expenses[key][memberId] = value;
  });
}

/**
 * Step 3のバリデーション
 */
function validateStep3() {
  // 少なくとも1か月分のデータが必要
  let hasAnyData = false;
  for (const key of Object.keys(state.expenses)) {
    if (hasExpenseData(state.expenses[key])) {
      hasAnyData = true;
      break;
    }
  }
  if (!hasAnyData) {
    alert('少なくとも1ヶ月分の医療費を入力してください。');
    return false;
  }
  return true;
}

// ============================================================
// 計算ロジック
// ============================================================

/**
 * 所得区分を判定する（70歳未満）
 *
 * @param {number} annualIncome - 世帯年収（万円）
 * @param {boolean} taxExempt - 住民税非課税かどうか
 * @returns {Object} 該当する区分の情報
 */
function getIncomeCategoryUnder70(annualIncome, taxExempt) {
  // 住民税非課税世帯は区分オ
  if (taxExempt) {
    return LIMIT_TAX_EXEMPT;
  }

  // 年収に基づいて区分を判定（上位区分から順に判定）
  for (const category of LIMIT_TABLE_UNDER_70) {
    if (annualIncome >= category.incomeMin) {
      return category;
    }
  }

  // フォールバック（到達しないはず）
  return LIMIT_TABLE_UNDER_70[LIMIT_TABLE_UNDER_70.length - 1];
}

/**
 * 所得区分を判定する（70歳以上）
 *
 * @param {number} annualIncome - 世帯年収（万円）
 * @param {boolean} taxExempt - 住民税非課税かどうか
 * @returns {Object} 該当する区分の情報
 */
function getIncomeCategoryOver70(annualIncome, taxExempt) {
  // 住民税非課税は低所得Ⅱ（簡略化のため）
  if (taxExempt) {
    return LIMIT_OVER_70_LOW_INCOME_II;
  }

  // 年収に基づいて区分を判定
  for (const category of LIMIT_TABLE_OVER_70) {
    if (annualIncome >= category.incomeMin) {
      return category;
    }
  }

  return LIMIT_TABLE_OVER_70[LIMIT_TABLE_OVER_70.length - 1];
}

/**
 * 自己負担限度額を計算する
 *
 * 計算方法：
 *   固定額 + (総医療費 − 基準額) × 1%
 *   ※ 基準額がない区分（エ、オなど）は固定額のみ
 *   ※ 総医療費は自己負担額から逆算する（通常は3割負担）
 *
 * @param {number} selfPayment - 窓口で支払った自己負担額（円）
 * @param {Object} category - 所得区分情報
 * @param {number} copayRatio - 自己負担割合（0.3 = 3割）
 * @returns {number} 自己負担限度額（円）
 */
function calculateLimit(selfPayment, category, copayRatio) {
  // 自己負担額から総医療費（10割）を逆算
  // 例：自己負担20万円 ÷ 0.3 = 総医療費 約66.7万円
  const totalMedicalCost = Math.round(selfPayment / copayRatio);

  if (category.threshold !== null && category.threshold !== undefined) {
    // 計算式あり: 固定額 + (総医療費 − 基準額) × 1%
    const variablePart = Math.max(0, (totalMedicalCost - category.threshold) * category.percentage);
    return Math.round(category.baseAmount + variablePart);
  } else if (category.householdBase !== undefined) {
    // 70歳以上用
    if (category.householdThreshold !== null && category.householdThreshold !== undefined) {
      const variablePart = Math.max(0, (totalMedicalCost - category.householdThreshold) * category.householdPercentage);
      return Math.round(category.householdBase + variablePart);
    }
    return category.householdBase;
  } else {
    // 固定額のみ
    return category.baseAmount;
  }
}

/**
 * 自己負担割合を判定する
 *
 * - 6歳未満（未就学児）：2割
 * - 6歳〜69歳：3割
 * - 70〜74歳：2割（現役並み所得者は3割）
 * - 75歳以上（後期高齢者）：1割（現役並み所得者は3割、一定以上所得者は2割）
 *
 * ※ 簡略化のため、以下のルールで算出
 */
function getCopayRatio(age, annualIncome) {
  if (age < 6) {
    return 0.2; // 未就学児：2割
  } else if (age < 70) {
    return 0.3; // 現役世代：3割
  } else if (age < 75) {
    // 70〜74歳：原則2割、年収370万以上は3割（現役並み）
    return annualIncome >= 370 ? 0.3 : 0.2;
  } else {
    // 75歳以上：原則1割、年収370万以上は3割
    // ※2022年10月〜一定以上所得者は2割
    if (annualIncome >= 370) return 0.3;
    if (annualIncome >= 200) return 0.2;
    return 0.1;
  }
}

/**
 * 支給見込み月を計算する
 *
 * 原則：診療月から約3ヶ月後
 * 例：1月の診療 → 4月頃に支給
 *
 * @param {string} monthKey - "YYYY-MM"形式
 * @returns {string} "YYYY年M月頃"
 */
function getEstimatedPaymentDate(monthKey) {
  const [year, month] = monthKey.split('-').map(Number);
  let payMonth = month + PAYMENT_DELAY_MONTHS;
  let payYear = year;
  if (payMonth > 12) {
    payYear++;
    payMonth -= 12;
  }
  return `${payYear}年${payMonth}月頃`;
}

/**
 * メイン計算関数：全月分の返金見込みを計算
 *
 * 計算手順：
 * 1. 各月ごとに世帯全体の自己負担額を合算
 * 2. 70歳未満は21,000円以上のもののみ合算対象
 * 3. 所得区分に基づき自己負担限度額を算出
 * 4. 合算額 − 限度額 = 返金見込み額
 * 5. 支給見込み月を算出
 *
 * @returns {Array} 各月の計算結果
 */
function calculateAll() {
  const results = [];

  for (const [monthKey, memberExpenses] of Object.entries(state.expenses)) {
    if (!hasExpenseData(memberExpenses)) continue;

    // ----- 各メンバーの情報と負担額を整理 -----
    const memberDetails = [];
    let totalEligible = 0;       // 合算対象の合計
    let totalSelfPayment = 0;    // 全自己負担額の合計

    for (const member of state.familyMembers) {
      const expense = memberExpenses[member.id] || 0;
      if (expense <= 0) continue;

      totalSelfPayment += expense;

      const isOver70 = member.age >= 70;
      const copayRatio = getCopayRatio(member.age, state.annualIncome);

      /**
       * 合算ルール：
       * - 70歳未満：自己負担額が21,000円以上のもののみ合算対象
       * - 70歳以上：金額にかかわらず全て合算可能
       */
      const isEligible = isOver70 || expense >= AGGREGATION_THRESHOLD_UNDER_70;

      if (isEligible) {
        totalEligible += expense;
      }

      memberDetails.push({
        memberId: member.id,
        name: member.name || `家族 ${member.id}`,
        age: member.age,
        expense,
        copayRatio,
        isOver70,
        isEligible,
        insuranceType: member.insuranceType,
      });
    }

    if (totalEligible <= 0) {
      // 合算対象の負担額がない場合
      results.push({
        monthKey,
        monthLabel: formatMonthLabel(monthKey),
        memberDetails,
        totalSelfPayment,
        totalEligible: 0,
        category: null,
        limit: 0,
        refund: 0,
        paymentDate: getEstimatedPaymentDate(monthKey),
        note: '合算対象となる自己負担額がありません（70歳未満は21,000円以上が対象）。',
      });
      continue;
    }

    // ----- 所得区分の判定 -----
    // 世帯内に70歳以上の高齢者がいるかどうかで分岐
    const hasOver70 = state.familyMembers.some(m => m.age >= 70);
    const hasUnder70 = state.familyMembers.some(m => m.age < 70);

    let category, limit;

    if (hasOver70 && !hasUnder70) {
      // 全員70歳以上 → 70歳以上のルールを適用
      category = getIncomeCategoryOver70(state.annualIncome, state.taxExempt);

      // 代表的な自己負担割合で限度額を計算
      const avgCopayRatio = memberDetails.reduce((sum, m) => sum + m.copayRatio, 0) / memberDetails.length;
      limit = calculateLimit(totalEligible, category, avgCopayRatio);
    } else {
      // 70歳未満が含まれる → 70歳未満のルールで合算
      category = getIncomeCategoryUnder70(state.annualIncome, state.taxExempt);

      // 多くの場合3割負担
      const primaryCopayRatio = 0.3;
      limit = calculateLimit(totalEligible, category, primaryCopayRatio);
    }

    // ----- 返金見込み額の算出 -----
    // 返金額 = 合算対象の自己負担合計 − 自己負担限度額
    const refund = Math.max(0, totalEligible - limit);

    results.push({
      monthKey,
      monthLabel: formatMonthLabel(monthKey),
      memberDetails,
      totalSelfPayment,
      totalEligible,
      category,
      limit,
      normalLimit: limit,         // 通常限度額（多数回該当との比較表示用に保持）
      refund,
      paymentDate: getEstimatedPaymentDate(monthKey),
      isMultipleHit: false,       // 多数回該当フラグ（Pass 2 で更新される）
      note: null,
    });
  }

  // 月順にソート
  results.sort((a, b) => a.monthKey.localeCompare(b.monthKey));

  // =============================================
  // Pass 2: 多数回該当の判定と再計算
  // =============================================
  // Pass 1（上記ループ）は既存ロジックのまま各月を独立計算。
  // Pass 2 では月をまたぐ「実績カウント」を行い、
  // 該当月の限度額を multipleLimit で上書きする。
  applyMultipleHitDiscount(results);

  return results;
}

/**
 * 多数回該当の判定と再計算
 *
 * ルール（厚生労働省・協会けんぽ）：
 *   療養を受けた月以前の12か月以内に、高額療養費の支給を
 *   3回以上受けた場合、4回目以降の月は multipleLimit（より低い
 *   固定額）が自己負担限度額として適用される。
 *
 * 注意：
 *   - 70歳以上の低所得Ⅰ・Ⅱ には多数回該当の適用なし（multipleLimit: null）
 *   - 本ツールでは簡略化のため世帯単位で判定
 *
 * @param {Array} results - calculateAll() の Pass 1 結果（月順ソート済み）
 */
function applyMultipleHitDiscount(results) {
  for (let i = 0; i < results.length; i++) {
    const current = results[i];

    // 返金がない月、カテゴリがない月はスキップ
    if (!current.category || current.refund <= 0) continue;

    // multipleLimit が null の区分（低所得Ⅰ・Ⅱ）は多数回該当の対象外
    if (current.category.multipleLimit == null) continue;

    // 当月より前の12か月以内で、高額療養費が発生した回数を数える
    const hitCount = countRecentHits(results, i);

    // 3回以上 → 当月は4回目以降にあたるため多数回該当を適用
    if (hitCount >= 3) {
      current.isMultipleHit = true;
      current.limit = current.category.multipleLimit;
      current.refund = Math.max(0, current.totalEligible - current.limit);
    }
  }
}

/**
 * 指定インデックスの月より前の結果から、
 * 対象月の12か月以内で高額療養費が発生した回数を返す
 *
 * @param {Array} results - 月順ソート済みの結果配列
 * @param {number} currentIndex - 判定対象の月のインデックス
 * @returns {number} 過去12か月以内の高額療養費発生回数
 */
function countRecentHits(results, currentIndex) {
  const current = results[currentIndex];
  const [curYear, curMonth] = current.monthKey.split('-').map(Number);

  let count = 0;
  for (let j = 0; j < currentIndex; j++) {
    // 返金が発生していない月はカウントしない
    if (results[j].refund <= 0) continue;

    const [y, m] = results[j].monthKey.split('-').map(Number);
    const diffMonths = (curYear - y) * 12 + (curMonth - m);

    // 1〜11か月前（当月は含まない）の実績をカウント
    if (diffMonths >= 1 && diffMonths <= 11) {
      count++;
    }
  }
  return count;
}

// ============================================================
// 結果表示
// ============================================================

/**
 * 計算結果をHTMLとして描画する
 */
function calculateAndShowResults() {
  const results = calculateAll();
  const resultArea = document.getElementById('resultArea');

  if (results.length === 0) {
    resultArea.innerHTML = `
      <div class="no-data">
        <span class="no-data__icon">📊</span>
        <p class="no-data__text">計算対象の医療費データがありません。</p>
      </div>
    `;
    return;
  }

  // ----- サマリー計算 -----
  const totalRefund = results.reduce((sum, r) => sum + r.refund, 0);
  const totalSelfPayment = results.reduce((sum, r) => sum + r.totalSelfPayment, 0);
  const totalLimit = results.reduce((sum, r) => sum + r.limit, 0);

  // 所得区分の表示（最初の有効な結果から取得）
  const firstValidResult = results.find(r => r.category);
  const categoryLabel = firstValidResult ? firstValidResult.category.label || firstValidResult.category.category : '—';

  let html = '';

  // ----- サマリーカード -----
  html += `
    <div class="result-summary">
      <div class="result-summary__label">返金見込み額（合計）</div>
      <div class="result-summary__value">¥${totalRefund.toLocaleString()}</div>
      <div class="result-summary__sub">全${results.length}ヶ月分の合計</div>

      <div class="result-summary__row">
        <div class="result-summary__item">
          <div class="result-summary__item-label">自己負担合計</div>
          <div class="result-summary__item-value">¥${totalSelfPayment.toLocaleString()}</div>
        </div>
        <div class="result-summary__item">
          <div class="result-summary__item-label">限度額合計</div>
          <div class="result-summary__item-value">¥${totalLimit.toLocaleString()}</div>
        </div>
        <div class="result-summary__item">
          <div class="result-summary__item-label">所得区分</div>
          <div class="result-summary__item-value">
            <span class="badge badge--category">${escapeHtml(categoryLabel)}</span>
          </div>
        </div>
      </div>
    </div>
  `;

  // ----- 月別詳細 -----
  for (const result of results) {
    html += renderMonthResult(result);
  }

  resultArea.innerHTML = html;
}

/**
 * 月別の結果カードをHTMLで返す
 */
function renderMonthResult(result) {
  let html = `<div class="month-result">`;

  html += `
    <div class="month-result__header">
      <span class="month-result__month">
        📅 ${escapeHtml(result.monthLabel)}
        ${result.isMultipleHit
          ? '<span class="badge badge--multiple">🔄 多数回該当</span>'
          : ''}
      </span>
      <span class="month-result__refund">返金見込み：¥${result.refund.toLocaleString()}</span>
    </div>
  `;

  if (result.note) {
    html += `<p style="font-size:0.85rem;color:var(--text-secondary);margin-bottom:12px;">${escapeHtml(result.note)}</p>`;
  }

  // メンバー別内訳
  if (result.memberDetails.length > 0) {
    html += `<table class="month-result__table">
      <thead>
        <tr>
          <th>名前</th>
          <th>年齢</th>
          <th>自己負担額</th>
          <th>合算対象</th>
        </tr>
      </thead>
      <tbody>`;

    for (const m of result.memberDetails) {
      html += `
        <tr>
          <td>${escapeHtml(m.name)}</td>
          <td>${m.age}歳</td>
          <td>¥${m.expense.toLocaleString()}</td>
          <td>${m.isEligible
            ? '<span style="color:var(--accent-success);">○</span>'
            : '<span style="color:var(--text-muted);">×（21,000円未満）</span>'
          }</td>
        </tr>
      `;
    }

    html += `</tbody></table>`;
  }

  // フッター
  html += `
    <div class="month-result__footer">
      <div>
        <span style="font-size:0.82rem;color:var(--text-muted);">
          合算対象計：¥${result.totalEligible.toLocaleString()}
          ｜ 限度額：¥${result.limit.toLocaleString()}
          ${result.isMultipleHit
            ? `（通常：¥${result.normalLimit.toLocaleString()} → 多数回：¥${result.limit.toLocaleString()}）`
            : ''}
        </span>
      </div>
      <div class="month-result__timing">
        🕐 支給見込み：${escapeHtml(result.paymentDate)}
      </div>
    </div>
  `;

  html += `</div>`;
  return html;
}

// ============================================================
// ユーティリティ
// ============================================================

/**
 * 月ラベルをフォーマット
 * "2025-01" → "2025年1月"
 */
function formatMonthLabel(monthKey) {
  const [year, month] = monthKey.split('-').map(Number);
  return `${year}年${month}月`;
}

/**
 * HTMLエスケープ
 */
function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}
