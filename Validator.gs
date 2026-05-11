/**
 * ==========================================
 * KONFIGURACJA - ZMIEŃ TE DANE DLA WALIDATORA
 * ==========================================
 */
const CONFIG_VAL = {
  FOLDER_ID: '15joOxNxc-zUMVMl7j9ii9hZJrPrFwBFG', 
  RECIPIENTS: [
    'mateusz.salasinski@vcsystem.pl'
  ],
  PRIMARY_TO: 'mateusz.salasinski@vcsystem.pl', // Adres docelowy do umieszczenia w To: pole i adres awaryjny błędów API
  FILE_NAME_PART: 'FILE_ZleceniaBATSystemoweiFormatkoweECHO2', 
};

// Wyrażenia regularne do walidacji 
const REGEX_BAT = /^BAT\d{5}$/;
const REGEX_LICENSE = /^AND[A-Z0-9]{9}$/;
const REGEX_IMEI = /^\d{15}$/;
const REGEX_PADS = /^(\d{6}|\d{12})-\d{10}$/;

/**
 * ==========================================
 * GŁÓWNE FUNKCJE DO WYWOŁYWANIA
 * ==========================================
 */
function manualValidation() {
  Logger.log("Uruchamiam RĘCZNĄ walidację CAŁEGO pliku.");
  runValidation(false);
}

function cyclicValidation() {
  Logger.log("Uruchamiam CYKLICZNĄ walidację NARASTAJĄCĄ (Sprawdzanie per fingerprint).");
  runValidation(true);
}

function runValidation(isCyclic) {
  const lock = LockService.getScriptLock();
  
  try {
    lock.waitLock(30000);
  } catch (e) {
    Logger.log("Nie można było uzyskać blokady skryptu. Inna instancja wciąż działa.");
    sendTechnicalAlert("Nakładanie się procesów walidatora", "Uruchomiono kolejną iterację ale poprzednia wciąż działa i trzyma bloki w środowisku deweloperskim. Skrypt bezpiecznie zgasł.");
    return;
  }

  let tempSheetId = null;
  let latestFile = null;

  try {
    const folder = DriveApp.getFolderById(CONFIG_VAL.FOLDER_ID);
    const recentFiles = getRecentlyStoredFiles(folder, 2, CONFIG_VAL.FILE_NAME_PART);
    
    if (recentFiles.length === 0) {
      Logger.log("Brak plików raportu we wskazanym folderze do walidacji. Przerywam.");
      return;
    }
    
    latestFile = recentFiles[0];
    const prevFile = recentFiles.length > 1 ? recentFiles[1] : null;

    Logger.log(`Analizuję plik: ${latestFile.getName()}`);
    tempSheetId = createTempSheetSafe(latestFile.getId());
    
    const ss = SpreadsheetApp.openById(tempSheetId);
    const sheet = ss.getSheets()[0];
    // Zabezpieczenie przed uszkodzeniem zer frontowych i intów przy dużych pulach 
    const data = sheet.getDataRange().getDisplayValues();
    
    if (data.length <= 1) {
      Logger.log("Arkusz jest całkowicie pusty lub posiada same nagłówki. Zamykam proces.");
      return;
    }
    
    const headers = data[0];
    const buPhrases = ['czy podjąłeś próbę przepięcia softu'];
    const buIndex = findColumnIndexVal(headers, buPhrases);
    
    const nrZleceniaIndex = findColumnIndexVal(headers, ['nr zlecenia']);
    const batIndex = findColumnIndexVal(headers, ['numer ekranu bat']);
    const licenseIndex = findColumnIndexVal(headers, ['wpisz numer licencji n', 'n sign player', 'nsign player']);
    const imeiIndex = findColumnIndexVal(headers, ['wpisz numer imei', 'imei w android settings']);
    const padsIndex = findColumnIndexVal(headers, ['nazwa urządzenia w pads4', 'petra asset']);

    // Blokada dla plików z popsutymi nagłówkami 
    const requiredColumns = [
      { name: 'Czy podjęto próbę przepięcia (BU)', index: buIndex },
      { name: 'Nr zlecenia', index: nrZleceniaIndex },
      { name: 'Numer ekranu BAT', index: batIndex },
      { name: 'Wpisz numer licencji n', index: licenseIndex },
      { name: 'Numer IMEI', index: imeiIndex },
      { name: 'Nazwa urządzenia PADS4', index: padsIndex }
    ];

    const missingColumns = requiredColumns.filter(col => col.index === -1).map(col => col.name);

    if (missingColumns.length > 0) {
      Logger.log(`KRYTYCZNE: Brak wymaganych kolumn: ${missingColumns.join(', ')}`);
      sendTechnicalAlert(`Awaria analizy raportu: Brak kolumn - ${missingColumns.join(', ')}`, `Plik źródłowy: ${latestFile.getName()} został błędnie osadzony na Dysku bez zachowania ustalonych standardów kolumn, co grozi brakiem weryfikacji. Skrypt został prewencyjnie odcięty.`);
      return;
    }

    const validators = [
      { field: 'numer ekranu BAT', index: batIndex, regex: REGEX_BAT, reasonFn: getReasonBAT },
      { field: 'numer licencji', index: licenseIndex, regex: REGEX_LICENSE, reasonFn: getReasonLicense },
      { field: 'numer IMEI', index: imeiIndex, regex: REGEX_IMEI, reasonFn: getReasonIMEI },
      { field: 'nazwa urządzenia PADS4', index: padsIndex, regex: REGEX_PADS, reasonFn: getReasonPADS }
    ];

    let previousStateMap = new Map();
    if (isCyclic && prevFile) {
       previousStateMap = extractPreviousStateMap(prevFile.getId(), validators, nrZleceniaIndex, buPhrases);
       Logger.log(`[Tryb Cykliczny] Załadowano ${previousStateMap.size} kluczy RecordKey ze stanami payload ze starego pliku.`);
    }

    let validationErrorsData = []; 
    let orangeRangesA1 = [];
    let newRecordsAnalyzedCount = 0;
    
    for (let i = 1; i < data.length; i++) {
      const row = data[i];
      const buValue = normalizeForValidation(row[buIndex]);
      
      if (buValue !== '') {
        let valNrZlecenia = normalizeForDisplay(row[nrZleceniaIndex]);
        let recordKey = valNrZlecenia;
        if (recordKey === "") {
          recordKey = "ROW_" + i; 
          valNrZlecenia = "Puste";
        }

        const payloadRaw = [
          row[batIndex],
          row[licenseIndex],
          row[imeiIndex],
          row[padsIndex]
        ];
        // Hash samego payloadu (z pominięciem nr zlecenia) do porównania czy stan pól jest identyczny
        const payloadFingerprint = payloadRaw.map(v => normalizeForValidation(v)).join('||');

        if (isCyclic) {
          if (previousStateMap.has(recordKey) && previousStateMap.get(recordKey) === payloadFingerprint) {
            continue; 
          }
        }

        newRecordsAnalyzedCount++;

        let rowErrors = [];

        validators.forEach(v => {
          const val = normalizeForValidation(row[v.index]);
          if (val && !v.regex.test(val)) {
            rowErrors.push({
              field: v.field,
              value: val,
              reason: v.reasonFn(val)
            });
            orangeRangesA1.push(sheet.getRange(i + 1, v.index + 1).getA1Notation());
          }
        });
        
        if (rowErrors.length > 0) {
          validationErrorsData.push({
            row: i + 1,
            dataIndex: i,
            nrZlecenia: valNrZlecenia,
            errors: rowErrors
          });
        }
      }
    }
    
    // Obliczenie w ile autentycznych okienek wejdzie korekta
    const correctionCount = validationErrorsData.reduce((sum, item) => sum + item.errors.length, 0);

    if (validationErrorsData.length > 0) {
      Logger.log(`Znaleziono uwagi w formacie. Optymalne pokolorowanie ${orangeRangesA1.length} komórek na #FDE68A poprzez RangeList.`);
      
      if(orangeRangesA1.length > 0) {
        sheet.getRangeList(orangeRangesA1).setBackground('#FDE68A');
      }

      // Moduł automatycznych kolumn wewnątrz Excela do raportowania (skalarne odciążenie Mail API)
      let maxErrorsInRow = 0;
      validationErrorsData.forEach(item => {
        if (item.errors.length > maxErrorsInRow) maxErrorsInRow = item.errors.length;
      });

      if (maxErrorsInRow > 0) {
        let newColumnsMatrix = [];
        let headerRow = [];
        for (let c = 0; c < maxErrorsInRow; c++) {
          headerRow.push(`Uwaga ${c + 1}`);
        }
        newColumnsMatrix.push(headerRow);
        
        let errDataMap = new Map();
        validationErrorsData.forEach(v => errDataMap.set(v.dataIndex, v));
        
        for (let i = 1; i < data.length; i++) {
          let errorColumns = Array(maxErrorsInRow).fill("");
          let errData = errDataMap.get(i);
          if (errData) {
             for(let e = 0; e < errData.errors.length; e++) {
                errorColumns[e] = `[${errData.errors[e].field}]: ${errData.errors[e].reason}`;
             }
          }
          newColumnsMatrix.push(errorColumns);
        }
        
        const lastCol = sheet.getLastColumn();
        sheet.getRange(1, lastCol + 1, newColumnsMatrix.length, maxErrorsInRow).setValues(newColumnsMatrix);
        sheet.getRange(1, lastCol + 1, 1, maxErrorsInRow).setBackground('#1e293b').setFontColor('#ffffff').setFontWeight('bold');
      }

      SpreadsheetApp.flush(); 
      
      const baseUrl = `https://docs.google.com/spreadsheets/d/${tempSheetId}/export?format=xlsx`;
      const options = { headers: { Authorization: "Bearer " + ScriptApp.getOAuthToken() } };
      
      // Retry API dla odratowania błędu wewnętrznego 500 w Google Sheets Blob
      const exportedBlob = retry(() => {
        return UrlFetchApp.fetch(baseUrl, options).getBlob();
      }, 3, 3000);
      exportedBlob.setName(`[UWAGI]_Walidacja_${latestFile.getName()}`);
      
      const timestamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'dd-MM-yyyy');
      const emailSubject = `Analiza raportu zleceń systemowych i formatkowych BAT z meblem ECHO PADS4 z dnia ${timestamp}`;

      let cyclicCardsHtml = "";
      if (isCyclic) {
        let errorRowsHtml = validationErrorsData.map(item => {
          let errsHtml = item.errors.map(e => `
            <div style="margin-bottom: 12px; margin-top: 12px;">
              <div style="color: #475569; font-size: 14px;">Pole: ${escapeHtml(e.field)}</div>
              <div style="color: #475569; font-size: 14px;">Wartość: ${escapeHtml(e.value)}</div>
              <div style="color: #475569; font-size: 14px;">Uwagi: ${escapeHtml(e.reason)}</div>
            </div>
          `).join('');
          
          return `
            <div style="margin-bottom: 16px; background-color: #ffffff; padding: 16px; border: 1px solid #e2e8f0; border-left: 4px solid #f59e0b; border-radius: 6px; font-family: Arial, sans-serif;">
              <div style="font-weight: 700; color: #1e293b; font-size: 14px; margin-bottom: 2px;">
                Wiersz ${item.row}
              </div>
              <div style="color: #1e293b; font-size: 14px; margin-bottom: 12px;">
                Nr zlecenia: ${escapeHtml(item.nrZlecenia)}
              </div>
              ${errsHtml}
            </div>
          `;
        }).join('');
        cyclicCardsHtml = `<div style="margin-bottom: 32px;">${errorRowsHtml}</div>`;
      }

      const htmlBody = `
      <div style="font-family: Arial, sans-serif; background-color: #f8fafc; padding: 24px 16px;">
        <div style="max-width: 800px; margin: 0 auto; background-color: #ffffff; border-radius: 8px; padding: 32px; border: 1px solid #f1f5f9; box-shadow: 0 1px 2px rgba(0,0,0,0.05);">
          
          <p style="color: #334155; font-size: 15px; margin-top: 0; margin-bottom: 16px;">Dzień dobry,</p>
          
          <p style="color: #334155; font-size: 15px; line-height: 1.6; margin-bottom: 8px; margin-top: 0;">
            W najnowszym raporcie wykryto wpisy wymagające uzupełnienia lub korekty formatu.
          </p>

          <div style="margin-top: 20px; margin-bottom: 32px; padding: 16px; background-color: #f1f5f9; border-radius: 6px; font-size: 15px; color: #334155;">
            ${isCyclic ? 'Przeanalizowane nowe wpisy:' : 'Przeanalizowane wszystkie wpisy:'} <strong>${newRecordsAnalyzedCount}</strong><br>
            Pozycje wymagające korekty: <strong>${correctionCount}</strong> (w ${validationErrorsData.length} wierszach)
          </div>
          
          ${isCyclic ? cyclicCardsHtml : ''}

          <p style="color: #334155; font-size: 15px; line-height: 1.6; margin-bottom: 32px;">
            ${isCyclic 
              ? 'Dla ułatwienia identyfikacji uszkodzonych komórek i ich szybkiej poprawy zaznaczono je na ciepły beżowy kolor w załączonym poniżej pliku Excel.'
              : 'Dla minimalizacji błędu i ułatwienia wprowadzania korekt, w załączonym poniżej pliku Excel dodano nową funkcję analizy:<br><br>1. Twoje komórki z usterkami formatowania zaznaczyliśmy beżowym kolorem,<br>2. <strong>Na samym końcu tabeli wygenerowaliśmy kolumny ("Uwaga 1", "Uwaga 2"), w których opisaliśmy konkretne powody błędu pod precyzyjny wiersz.</strong>'
            }
          </p>

          <p style="color: #334155; font-size: 15px; line-height: 1.6; margin-bottom: 32px;">
            Poprawione dane proszę przesłać w odpowiedzi na tego maila oraz zaktualizować w głównym pliku źródłowym.
          </p>

          <div style="border-top: 1px solid #e2e8f0; padding-top: 16px; text-align: left;">
            <p style="color: #94a3b8; font-size: 12px; margin: 0;">
              Wiadomość wygenerowana automatycznie.<br>
              <strong>System weryfikacji</strong>
            </p>
          </div>
        </div>
      </div>
      `;
      
      const plainTextFallback = `Dzień dobry,

W najnowszym raporcie wykryto wpisy wymagające uzupełnienia lub korekty formatu.
Dla ułatwienia, komórki wymagające poprawy zaznaczono w załączonym pliku Excel, a na samym końcu tabeli wygenerowano dodatkowe kolumny nazywające dokładny powód usterki we wskazanym rzędzie.

Otwórz tę wiadomość w kliencie obsługującym HTML.`;
                        
      GmailApp.sendEmail(
        CONFIG_VAL.PRIMARY_TO, 
        emailSubject,
        plainTextFallback,
        {
          bcc: CONFIG_VAL.RECIPIENTS.join(','),
          htmlBody: htmlBody,
          attachments: [exportedBlob],
          name: 'System weryfikacji'
        }
      );
      Logger.log("Wysłano powiadomienie o uwagach dla dostawcy.");
      
    } else {
      Logger.log(`Nie znaleziono uwag formatów. Wysłano podsumowanie o ${newRecordsAnalyzedCount} czystych rekordach.`);
      
      const timestamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'dd-MM-yyyy');
      const emailSubject = `Analiza raportu zleceń systemowych i formatkowych BAT z meblem ECHO PADS4 z dnia ${timestamp}`;
      
      const okBodyHtml = `
      <div style="font-family: Arial, sans-serif; background-color: #f1f5f9; padding: 24px 16px;">
        <div style="max-width: 800px; margin: 0 auto; background-color: #ffffff; border-radius: 12px; padding: 32px; box-shadow: 0 2px 4px rgba(0,0,0,0.05);">
          
          <p style="color: #334155; font-size: 16px; margin-top: 0; margin-bottom: 16px;">Dzień dobry,</p>
          
          <p style="color: #334155; font-size: 16px; line-height: 1.6; margin-bottom: 24px;">
            Wszystko gra! Twój najnowszy raport przeszedł automatyczną weryfikację bez żadnych uwag. Wszystkie formaty danych są poprawne.
          </p>

          <p style="color: #334155; font-size: 16px; margin-bottom: 8px;">
            Przeanalizowane wpisy: <strong>${newRecordsAnalyzedCount}</strong>
          </p>
          <p style="color: #334155; font-size: 16px; margin-bottom: 32px; margin-top: 0;">
            Wykryte uwagi: <strong>0</strong>
          </p>
          
          <div style="border-top: 1px solid #e2e8f0; padding-top: 16px; text-align: left;">
            <p style="color: #94a3b8; font-size: 12px; margin: 0;">
              Wiadomość wygenerowana automatycznie.<br>
              <strong>System weryfikacji</strong>
            </p>
          </div>
        </div>
      </div>
      `;
      
      const okPlainTextFallback = `Dzień dobry,

Wszystko gra! Twój najnowszy raport przeszedł automatyczną weryfikację bez żadnych uwag. Wszystkie formaty danych są poprawne.

Przeanalizowane wpisy: ${newRecordsAnalyzedCount}
Wykryte uwagi: 0`;
      
      GmailApp.sendEmail(
        CONFIG_VAL.PRIMARY_TO, 
        emailSubject,
        okPlainTextFallback,
        {
          bcc: CONFIG_VAL.RECIPIENTS.join(','),
          htmlBody: okBodyHtml,
          name: 'System weryfikacji'
        }
      );
    }
    
  } catch(e) {
    Logger.log("Błąd wykonywania procesu walidacji: " + e.toString());
    sendTechnicalAlert(`Krytyczny błąd skryptu weryfikacji`, `Proces ewaluacji rzucił błędem. Sprawdź logi Apps Script:\n\n${e.stack}`);
  } finally {
    if (tempSheetId) {
      try { DriveApp.getFileById(tempSheetId).setTrashed(true); } catch (e) { Logger.log('Nie udało wyrzucić się pliku.'); }
    }
    if (lock) {
      lock.releaseLock();
    }
  }
}

/**
 * ==========================================
 * POMOCNICZE WYZNACZNIKI POWODÓW ODRZUCENIA
 * ==========================================
 */
function getReasonBAT(val) {
  if (!val.toUpperCase().startsWith('BAT')) return "brak wymaganego przedrostka BAT";
  if (val.toUpperCase().startsWith('BAT') && !val.startsWith('BAT')) return "przedrostek zapisany małymi literami zamiast dużych";
  if (val.length > 8) return "zbyt duża liczba znaków względem przyjętego formatu";
  if (val.length < 8) return "zbyt mała liczba znaków względem przyjętego formatu";
  return "zawiera niedozwolone znaki zamiast pięciu cyfr na końcu";
}

function getReasonLicense(val) {
  if (!val.toUpperCase().startsWith('AND')) return "brak wymaganego przedrostka AND";
  if (val.toUpperCase().startsWith('AND') && !val.startsWith('AND')) return "przedrostek zapisany małymi literami zamiast dużych";
  if (val.length > 12) return "zbyt duża liczba znaków względem przyjętego formatu";
  if (val.length < 12) return "zbyt mała liczba znaków względem przyjętego formatu";
  if (/[a-z]/.test(val)) return "użyto małych liter (wymagane formatowanie z użyciem wielkich liter)";
  return "zawiera niedozwolone znaki specjalne";
}

function getReasonIMEI(val) {
  if (val.length > 15) return "zbyt duża liczba znaków względem przyjętego formatu";
  if (val.length < 15) return "zbyt mała liczba znaków względem przyjętego formatu";
  if (/[a-zA-Z]/.test(val)) return "zawiera litery, podczas gdy dozwolone są wyłącznie cyfry i separator -";
  if (/\D/.test(val)) return "zawiera niedozwolone znaki, np. spacje lub myślniki";
  return "format niezgodny ze specyfikacją";
}

function getReasonPADS(val) {
  if (val.includes('_')) return "użyto znaku podkreślenia _ zamiast separatora -";
  if (!val.includes('-')) return "brak wymaganego separatora -";
  const parts = val.split('-');
  if (parts.length > 2) return "zbyt duża liczba separatorów „-” względem przyjętego formatu";
  if (parts[0].length !== 6 && parts[0].length !== 12) return "nieodpowiednia liczba cyfr w pierwszej części (oczekiwane 6 lub 12 cyfr)";
  if (parts[1].length !== 10) return "nieodpowiednia liczba cyfr po separatorze (wymagane dokładnie 10 cyfr)";
  if (/[a-zA-Z]/.test(val)) return "zawiera litery, podczas gdy dozwolone są wyłącznie cyfry i separator -";
  return "format niezgodny ze specyfikacją";
}

/**
 * ==========================================
 * POMOCNICZE / HELPERS SCRIPT
 * ==========================================
 */
function getRecentlyStoredFiles(folder, count, namePartMatch) {
  const files = folder.getFiles();
  let fileList = [];
  while (files.hasNext()) {
    const file = files.next();
    if (file.getName().includes(namePartMatch)) {
      const dateMatch = file.getName().match(/\d{4}-\d{2}-\d{2}/);
      fileList.push({
        file: file,
        dateStr: dateMatch ? dateMatch[0] : "0000-00-00",
        name: file.getName()
      });
    }
  }
  fileList.sort((a, b) => b.dateStr.localeCompare(a.dateStr) || b.name.localeCompare(a.name));
  return fileList.slice(0, count).map(obj => obj.file);
}

function normalizeForValidation(value) {
  if (value === null || value === undefined) return '';
  return String(value).replace(/\s+/g, ' ').trim();
}

function normalizeForDisplay(value) {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function findColumnIndexVal(headers, phrases) {
  const normalizedPhrases = phrases.map(p => p.toLowerCase());
  for (let i = 0; i < headers.length; i++) {
    const h = normalizeForValidation(headers[i]).toLowerCase();
    if (normalizedPhrases.some(p => h.includes(p))) {
      return i;
    }
  }
  return -1;
}

function retry(fn, attempts, delayMs) {
  let lastError;
  for (let i = 0; i < attempts; i++) {
    try {
      return fn();
    } catch (e) {
      lastError = e;
      Utilities.sleep(delayMs);
    }
  }
  throw lastError;
}

function sendTechnicalAlert(subject, text) {
  try {
    GmailApp.sendEmail(
      CONFIG_VAL.PRIMARY_TO, 
      `[SYSTEM WERYFIKACJI ALERT] ${subject}`,
      text,
      { name: 'System Weryfikacji' }
    );
  } catch(e) {
    Logger.log("Awaria wysyłki alarmu: " + e.toString());
  }
}

function createTempSheetSafe(fileId) {
  const file = DriveApp.getFileById(fileId);
  const mimeType = file.getMimeType();
  
  if (mimeType === MimeType.GOOGLE_SHEETS) {
    return file.makeCopy('Temp_Validation_Sheet_' + Date.now()).getId();
  }
  
  const blob = file.getBlob();
  blob.setContentType('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'); 
  
  const resourceParams = {
    title: 'Temp_Validation_Sheet_' + Date.now(), 
    name: 'Temp_Validation_Sheet_' + Date.now(),  
    mimeType: MimeType.GOOGLE_SHEETS
  };
  
  let tempId = null;
  try {
    tempId = Drive.Files.create(resourceParams, blob).id;
  } catch(e) {
    tempId = Drive.Files.insert({title: resourceParams.title, mimeType: MimeType.GOOGLE_SHEETS}, blob, {convert: true}).id;
  }
  
  Utilities.sleep(3000); 
  return tempId;
}

function buildRowFingerprint(rowObj) {
  return [
    rowObj.nrZlecenia,
    rowObj.bat,
    rowObj.license,
    rowObj.imei,
    rowObj.pads
  ].map(v => normalizeForValidation(v)).join('||');
}

function extractPreviousStateMap(fileId, validators, nrZleceniaIndex, buPhrases) {
  let tempIdCounter = null;
  let stateMap = new Map();
  try {
     tempIdCounter = createTempSheetSafe(fileId);
     const data = SpreadsheetApp.openById(tempIdCounter).getSheets()[0].getDataRange().getDisplayValues();
     if (data.length <= 1) return stateMap;
    
     const buIndex = findColumnIndexVal(data[0], buPhrases);
     if(buIndex === -1) return stateMap;
    
     for(let i=1; i < data.length; i++) {
        const row = data[i];
        if(normalizeForValidation(row[buIndex]) !== '') {
          let recordKey = nrZleceniaIndex !== -1 ? normalizeForDisplay(row[nrZleceniaIndex]) : "";
          if (recordKey === "") {
             recordKey = "ROW_" + i; 
          }
          const payloadRaw = [
            validators.find(v => v.field === 'numer ekranu BAT').index !== -1 ? row[validators.find(v => v.field === 'numer ekranu BAT').index] : "",
            validators.find(v => v.field === 'numer licencji').index !== -1 ? row[validators.find(v => v.field === 'numer licencji').index] : "",
            validators.find(v => v.field === 'numer IMEI').index !== -1 ? row[validators.find(v => v.field === 'numer IMEI').index] : "",
            validators.find(v => v.field === 'nazwa urządzenia PADS4').index !== -1 ? row[validators.find(v => v.field === 'nazwa urządzenia PADS4').index] : ""
          ];
          const payloadFingerprint = payloadRaw.map(v => normalizeForValidation(v)).join('||');
          stateMap.set(recordKey, payloadFingerprint);
        }
     }
     return stateMap;
  } catch(e) { 
     Logger.log("Nieudane wyciągnięcie mapy stanu ze starego pliku: " + e.toString()); 
     return stateMap; 
  } finally {
     if (tempIdCounter) {
       try { DriveApp.getFileById(tempIdCounter).setTrashed(true); } 
       catch (e) {} 
     }
  }
}
