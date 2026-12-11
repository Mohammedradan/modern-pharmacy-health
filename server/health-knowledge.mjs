const nhs = (path) => ({name:'NHS',url:'https://www.nhs.uk/'+path+'/'});
const bund = (path) => ({name:'gesund.bund.de',url:'https://gesund.bund.de/'+path});
const directory = {name:'MedlinePlus',url:'https://medlineplus.gov/healthtopics.html'};
const languages={German:0,Arabic:1,English:2};
const guide = {
  cold: {
    match:/erkält|schnupfen|halsweh|halsschmerz|husten(?=\W|$)|huste(?=\W|$)|زكام|رشح|سعال|التهاب الحلق|\b(?:cold|cough|sore throat|runny nose)\b/iu,
    names:['Erkältung, Husten oder Halsweh','الزكام أو السعال أو ألم الحلق','Cold, cough or sore throat'],
    tips:[
      'Ruhe und ausreichend Flüssigkeit können helfen. Bei Halsweh können kühle oder weiche Speisen angenehmer sein. Rauch kann den Hals zusätzlich reizen.',
      'قد تساعد الراحة وشرب السوائل. إذا كان الحلق يؤلمك، فقد يكون الطعام البارد أو الطري أسهل. قد يزيد الدخان من تهيّج الحلق.',
      'Rest and fluids can help. Cool or soft foods may be more comfortable if your throat is sore. Avoid smoke.'
    ],
    warning:[
      'Lass hohes Fieber, sich verschlimmernde Beschwerden oder fehlende Besserung ärztlich abklären. Bei deutlicher Atemnot oder wenn du nicht schlucken kannst und Speichel aus dem Mund läuft, hol sofort Notfallhilfe.',
      'اطلب تقييمًا طبيًا عند ارتفاع الحرارة بشدة أو تفاقم الأعراض أو عدم تحسنها. اطلب مساعدة طارئة فورًا عند صعوبة التنفس الشديدة أو تعذّر البلع مع سيلان اللعاب.',
      'Seek medical advice for a high fever, worsening symptoms or symptoms that do not improve. Get emergency help for serious breathing difficulty or drooling because you cannot swallow.'
    ],
    sources:[bund('erkaeltung'),nhs('symptoms/sore-throat')]
  },
  headache: {
    match:/kopfschmerz|kopf.{0,14}(?:weh|schmerz)|migrän|صداع|شقيقة|\b(?:headache|migraine)\b/iu,
    names:['Kopfschmerzen','الصداع','Headache'],
    tips:[
      'Trink ausreichend Wasser, iss regelmäßig und gönn dir Ruhe. Längere Bildschirmarbeit zu unterbrechen kann hilfreich sein. Bei wiederkehrenden Schmerzen kann ein Kopfschmerztagebuch für den Arzttermin nützlich sein.',
      'اشرب ماءً كافيًا، وتناول الطعام بانتظام وخذ قسطًا من الراحة. قد يساعد أخذ فترات راحة من الشاشة. إذا تكرر الصداع، قد يفيد تسجيل أوقاته وأعراضه قبل مراجعة الطبيب.',
      'Drink enough water, eat regularly and rest. Take breaks from long periods in front of a screen. A headache diary may help if headaches recur.'
    ],
    warning:[
      'Lass wiederkehrende oder stärker werdende Kopfschmerzen abklären. Hol sofort Notfallhilfe, wenn der Schmerz plötzlich extrem stark einsetzt oder mit Sprachstörungen, Lähmung oder Verwirrtheit einhergeht.',
      'راجع الطبيب إذا كان الصداع يتكرر أو يشتد. اطلب مساعدة طارئة إذا بدأ الألم فجأة وبشدة كبيرة أو ترافق مع صعوبة في الكلام أو ضعف في أحد الأطراف أو تشوش.',
      'Seek medical advice for recurring or worsening headaches. Get emergency help for a sudden, extremely severe headache or one accompanied by trouble speaking, weakness or confusion.'
    ],
    sources:[nhs('symptoms/headaches')]
  },
  diarrhoea: {
    match:/durchfall|erbr(?:ech|ich|och)|übergeben|magen[ -]?darm|إسهال|اسهال|قيء|استفراغ|\b(?:diarrh(?:oe|e)a|vomit(?:ing)?|stomach bug)\b/iu,
    names:['Durchfall oder Erbrechen','الإسهال أو القيء','Diarrhoea or vomiting'],
    tips:[
      'Trink regelmäßig. Bei Übelkeit können kleine Schlucke leichter sein. Eine orale Rehydratationslösung aus der Apotheke kann bei Flüssigkeits- und Salzverlust helfen.',
      'اشرب السوائل بانتظام. عند الغثيان قد يكون تناول رشفات صغيرة أسهل. يمكن أن يساعد محلول الإماهة الفموي من الصيدلية على تعويض السوائل والأملاح.',
      'Drink regularly. If you feel sick, try small sips. An oral rehydration solution from a pharmacy can help replace lost fluid and salts.'
    ],
    warning:[
      'Such zeitnah ärztliche Hilfe bei Blut im Stuhl, starken Schmerzen, wenn du keine Flüssigkeit bei dir behalten kannst oder deutlich weniger Urin ausscheidest und dir schwindelig ist.',
      'اطلب تقييمًا طبيًا سريعًا عند وجود دم في البراز أو ألم شديد، أو إذا لم تستطع الاحتفاظ بالسوائل، أو قلّ البول بوضوح مع الدوار.',
      'Seek prompt medical help for blood in the stool, severe pain, inability to keep fluids down, or noticeably less urine together with dizziness.'
    ],
    sources:[bund('durchfall'),nhs('symptoms/diarrhoea-and-vomiting')]
  },
  fever: {
    match:/fieber|hohe temperatur|حمى|حرارة مرتفعة|حرارتي|\b(?:fever|high temperature)\b/iu,
    names:['Fieber bei Erwachsenen','الحمّى عند البالغين','Fever in adults'],
    tips:[
      'Ruhe dich aus und trink regelmäßig, damit du nicht austrocknest. Ein Thermometer hilft, den Verlauf zu beobachten.',
      'خذ قسطًا من الراحة واشرب السوائل بانتظام لتجنب الجفاف. يساعد ميزان الحرارة في متابعة الحالة.',
      'Rest and drink fluids regularly to avoid dehydration. A thermometer can help you monitor how it changes.'
    ],
    warning:[
      'Such ärztlichen Rat, wenn das Fieber trotz Maßnahmen zu Hause anhält oder schlimmer wird. Bei Säuglingen und Kindern gelten andere Empfehlungen.',
      'اطلب تقييمًا طبيًا إذا استمرت الحرارة أو ازدادت رغم العناية في المنزل. للرضّع والأطفال إرشادات مختلفة.',
      'Seek medical advice if the fever persists or worsens despite home care. Different guidance applies to babies and children.'
    ],
    sources:[nhs('symptoms/fever-in-adults')]
  },
  childfever: {
    match:/(?:fieber|حمى|حرارة|fever).{0,35}(?:baby|kind|säugling|طفل|رضيع|child|infant)|(?:baby|kind|säugling|طفل|رضيع|child|infant).{0,35}(?:fieber|حمى|حرارة|fever)/iu,
    names:['Fieber bei einem Kind','الحمّى عند الأطفال','Fever in a child'],
    tips:[
      'Biete regelmäßig Flüssigkeit an und beobachte, wie es dem Kind geht. Bei einem Baby unter drei Monaten mit 38 °C oder mehr solltest du umgehend ärztlichen Rat einholen.',
      'قدّم السوائل بانتظام وراقب حالة الطفل. اطلب تقييمًا طبيًا فورًا إذا كانت حرارة رضيع أقل من ثلاثة أشهر 38 درجة مئوية أو أكثر.',
      'Offer fluids regularly and monitor how the child is doing. Get urgent medical advice if a baby under three months has a temperature of 38°C or more.'
    ],
    warning:[
      'Hol sofort Notfallhilfe, wenn das Kind schlecht Luft bekommt, kaum weckbar ist oder einen Ausschlag hat, der beim Drücken nicht verblasst.',
      'اطلب مساعدة طارئة إذا واجه الطفل صعوبة في التنفس أو كان من الصعب إيقاظه أو ظهر طفح لا يختفي عند الضغط عليه.',
      'Get emergency help if the child struggles to breathe, is difficult to wake, or has a rash that does not fade under pressure.'
    ],
    sources:[nhs('symptoms/fever-in-children')]
  },
  stomach: {
    match:/bauchweh|bauchschmerz|magenschmerz|ألم البطن|وجع البطن|ألم المعدة|\b(?:stomach ache|stomach pain|abdominal pain)\b/iu,
    names:['Bauchschmerzen','ألم البطن','Stomach pain'],
    tips:[
      'Bauchschmerzen können viele Ursachen haben. Für eine Beratung hilft es, zu beschreiben, wo der Schmerz sitzt, wann er begonnen hat und welche anderen Beschwerden dazukommen.',
      'لألم البطن أسباب متعددة. عند طلب المشورة، اذكر مكان الألم ومتى بدأ والأعراض الأخرى المصاحبة له.',
      'Stomach pain can have many causes. When you seek advice, note where the pain is, when it started, and any other symptoms.'
    ],
    warning:[
      'Lass anhaltende oder wiederkehrende Bauchschmerzen abklären. Hol sofort Notfallhilfe bei plötzlich einsetzendem oder sehr starkem Schmerz, blutigem Erbrechen oder schwarzem, teerartigem Stuhl.',
      'اطلب تقييمًا إذا استمر الألم أو تكرر. اطلب مساعدة طارئة عند ألم مفاجئ أو شديد جدًا أو قيء دموي أو براز أسود قطراني.',
      'Get medical advice if the pain persists or returns. Get emergency help for sudden or very severe pain, vomiting blood, or black, tarry stools.'
    ],
    sources:[nhs('symptoms/stomach-ache')]
  },

  reflux: {
    match:/sodbrennen|reflux|saures aufstoßen|حرقة المعدة|حموضة|ارتجاع|\b(?:heartburn|acid reflux)\b/iu,
    names:['Sodbrennen und Reflux','حرقة المعدة والارتجاع','Heartburn and reflux'],
    tips:[
      'Kleinere Mahlzeiten können helfen. Meide Lebensmittel, nach denen du regelmäßig Beschwerden hast, und iss möglichst nicht in den letzten drei bis vier Stunden vor dem Schlafengehen.',
      'قد تساعد الوجبات الصغيرة. تجنّب الأطعمة التي تلاحظ أنها تثير الأعراض، وحاول عدم تناول الطعام خلال الساعات الثلاث إلى الأربع التي تسبق النوم.',
      'Try smaller meals. Avoid foods that reliably trigger symptoms and avoid eating in the three to four hours before bed.'
    ],
    warning:[
      'Lass häufiges Sodbrennen, Schluckbeschwerden, wiederholtes Erbrechen oder ungewollten Gewichtsverlust ärztlich abklären. Akute starke Brustschmerzen sind ein Notfall.',
      'اطلب تقييمًا طبيًا عند تكرار الحرقة أو صعوبة البلع أو تكرر القيء أو نقص الوزن دون قصد. ألم الصدر الحاد والشديد حالة طارئة.',
      'Seek medical advice for frequent heartburn, difficulty swallowing, repeated vomiting or unexplained weight loss. Sudden severe chest pain is an emergency.'
    ],
    sources:[nhs('conditions/heartburn-and-acid-reflux'),bund('notfallnummern')]
  },
  constipation: {
    match:/verstopfung|harten stuhl|إمساك|امساك|\b(?:constipation|constipated)\b/iu,
    names:['Verstopfung bei Erwachsenen','الإمساك عند البالغين','Constipation in adults'],
    tips:[
      'Trink ausreichend, erhöhe den Ballaststoffanteil im Essen langsam und beweg dich regelmäßig. Geh zur Toilette, wenn du Stuhldrang spürst.',
      'اشرب سوائل كافية، وزد الألياف الغذائية تدريجيًا وتحرك بانتظام. اذهب إلى الحمام عند الشعور بالحاجة.',
      'Drink enough fluids, increase fibre gradually and move regularly. Try not to put off going to the toilet when you feel the urge.'
    ],
    warning:[
      'Lass anhaltende oder wiederkehrende Verstopfung sowie Blut im Stuhl, Bauchschmerzen oder unbeabsichtigten Gewichtsverlust ärztlich abklären.',
      'راجع الطبيب إذا استمر الإمساك أو تكرر، أو ظهر دم في البراز أو ألم بالبطن أو نقص وزن دون قصد.',
      'Get medical advice for persistent or recurring constipation, blood in the stool, abdominal pain or unexplained weight loss.'
    ],
    sources:[nhs('conditions/constipation')]
  },
  diabetes: {
    match:/diabet|zuckerkrank|السكري|داء السكر|\bblood sugar\b/iu,
    names:['Typ-2-Diabetes','السكري من النوع الثاني','Type 2 diabetes'],
    tips:[
      'Bei Typ-2-Diabetes steigt der Blutzucker, weil Insulin schlechter wirkt. Bewegung und eine ausgewogene Ernährung können Teil der Behandlung sein. Welche Behandlung passt, wird individuell festgelegt.',
      'يرتفع سكر الدم في السكري من النوع الثاني لأن تأثير الإنسولين يضعف. قد تكون الحركة والتغذية المتوازنة جزءًا من العلاج. يحدد المختص الخطة المناسبة لكل شخص.',
      'In type 2 diabetes, blood sugar rises because insulin is less effective. Physical activity and a balanced diet can be part of treatment, which is tailored to the individual.'
    ],
    warning:[
      'Bei Verdacht lass deinen Blutzucker ärztlich prüfen. Ändere verschriebene Medikamente nur nach Rücksprache mit dem Behandlungsteam.',
      'إذا اشتبهت في السكري، فاطلب فحص سكر الدم لدى طبيب. لا تغيّر الأدوية الموصوفة إلا بعد مراجعة فريق العلاج.',
      'If you suspect diabetes, arrange a blood sugar check with a clinician. Discuss changes to prescribed medicines with your care team.'
    ],
    sources:[bund('diabetes-typ-2')]
  },
  hypertension: {
    match:/bluthochdruck|hohen? blutdruck|ارتفاع ضغط|ضغط الدم المرتفع|\b(?:hypertension|high blood pressure)\b/iu,
    names:['Bluthochdruck','ارتفاع ضغط الدم','High blood pressure'],
    tips:[
      'Bluthochdruck verursacht oft keine spürbaren Beschwerden. Für die Beurteilung sind wiederholte Messungen wichtig. Bewegung und weniger Salz können zur Behandlung beitragen.',
      'ارتفاع ضغط الدم كثيرًا ما يكون بلا أعراض واضحة. القياسات المتكررة مهمة للتقييم. قد تساعد الحركة وتقليل الملح كجزء من العلاج.',
      'High blood pressure often has no noticeable symptoms. Repeated measurements help establish whether it is high. Physical activity and reducing salt may help as part of treatment.'
    ],
    warning:[
      'Besprich wiederholt erhöhte Werte mit einer Arztpraxis und ändere verschriebene Medikamente nur nach Rücksprache. Bei akuten starken Brustschmerzen, Atemnot oder plötzlich auftretenden Lähmungen gilt der Notruf.',
      'ناقش القراءات المرتفعة المتكررة مع طبيب، ولا تغيّر علاجك الموصوف دون الرجوع إليه. عند ألم الصدر الشديد أو ضيق التنفس الشديد أو الشلل المفاجئ اتصل بالطوارئ.',
      'Discuss repeatedly high readings with a clinician and consult them before changing prescribed medicine. Get emergency help for severe chest pain, serious breathing difficulty or sudden paralysis.'
    ],
    sources:[bund('bluthochdruck'),bund('notfallnummern')]
  }
};

const urgent=/(?:stark\p{L}*|heftig\p{L}*|plötzlich\p{L}*|akut\p{L}*|seit eben).{0,24}(?:brustschmerzen?|brustdruck|atemnot|lähmung|sprachstörung|kopfschmerz)|(?:brustschmerzen?|brustdruck|atemnot).{0,20}(?:stark|heftig|plötzlich|akut)|keine luft|bekomme kaum luft|bewusstlos|nicht weckbar|(?:severe|sudden).{0,18}(?:chest pain|shortness of breath|breathing difficulty|weakness on one side|headache)|can(?:not|'t) breathe|unconscious|ألم شديد في الصدر|ضيق تنفس شديد|لا أستطيع التنفس|فاقد الوعي|فقدان الوعي|شلل مفاجئ/iu;
const urgentExtra=/(?:brustschmerz\p{L}*|brustdruck).{0,40}(?:atemnot|kalter schweiß)|(?:atemnot|kalter schweiß).{0,40}(?:brustschmerz|brustdruck)|(?:plötzlich|sehr stark).{0,16}bauchschmerz|erbreche blut|(?:blutiges?\s+erbrechen)|vomiting blood|أتقيأ دمًا|قيء دموي/iu;
const currentBreathing=/(?:ich|er|sie) (?:habe|hat|bekomme|bekommt).{0,12}atemnot|(?:i|she|he) (?:have|has) shortness of breath|أعاني من ضيق (?:في )?التنفس/iu;
const youngFever=/(?:baby|säugling|infant|رضيع).{0,60}(?:(?:3[89]|4[0-2])(?:[,.]\d)?\s*(?:grad|°|درجة)|حرار(?:ة|ته|تها))/iu;

const medication=/(?:welch\p{L}*|was für|was kann ich|was soll ich|welche darf ich).{0,55}(?:medikament|tablette|schmerzmittel|antibioti|einnehmen|spritzen)|(?:dosierung|wechselwirkung|überdos|dosis|\bdosage\b|\bdose\b|what (?:drug|medicine|medication) (?:should|can)|(?:wie viel|wann|darf ich|kann ich).{0,45}(?:einnehmen|tabletten|kombinieren)|جرع[هة]|جرعات|تداخلات|ايش اخذ|ماذا (?:أ|ا)تناول)/iu;
const unsupportedConditions=/\b(?:asthma|bronchitis|rheuma|arthritis|epilepsie|epilepsy|depression|covid(?:-19)?|pneumonia|lungenentzündung|grippe|influenza|allergie|allergy|ekzem|eczema)\b|ربو|اكتئاب|حساسية|التهاب رئوي|الإنفلونزا|أنفلونزا/iu;
const broadQuestion=/was hilft (?:bei|gegen)|was tun bei|how (?:can I|to) (?:ease|relieve)|ما الذي (?:يخفف|يساعد)/iu;

const healthSignals=/krank(?:heit|heiten)?|beschwerden|symptom|gesundheit|entzündung|schmerzen|übelkeit|schwindel|allergie|virus|infektion|selbsthilfe|nebenwirkung|diagnos|ausschlag|مر[ضض]|ألم|وجع|أعراض|اعراض|التهاب|مرض|حساسي[هة]|علاج|\b(?:disease|illness|symptoms?|pain|infection|health|side effects?|allergy|nausea|rash)\b/iu;
const topicList=['childfever',...Object.keys(guide).filter(topic=>topic!=='childfever')];
export const healthTopics=Object.keys(guide);

export function healthSignal(message) {
  if (urgent.test(message)||urgentExtra.test(message)||currentBreathing.test(message)) return {kind:'urgent'};
  const topic=youngFever.test(message)?'childfever':topicList.find(key=>guide[key].match.test(message));
  const named=unsupportedConditions.test(message);
  return topic || named || medication.test(message) || healthSignals.test(message) || broadQuestion.test(message)
    ? {kind:medication.test(message)?'medication':'information',topic:topic||null,named}
    : null;
}

export function isHealthFollowUp(message) {
  // Match short follow-ups to an already active health topic. A new topic is detected independently.
  return /^(?:und\b|was\b|wie\b|wann\b|warum\b|okay\b|also\b|geht das\b|hilft\b|ist das\b|noch\b|and\b|what\b|how\b|when\b|why\b|can\b|هل|وماذا|ومتى|طيب|كيف|متى|لماذا|ماذا)/iu.test(message) &&
    !/(?:bestellung|liefer|zahlung|bestellstatus|konto|hochlad|supportticket|order status|delivery|checkout|payment|رفع|توصيل|طلب[يي]|حساب)/iu.test(message);
}

export function healthAnswer(language,signal,topic,focus='overview') {
  const idx=languages[language]??2;
  const card=Object.hasOwn(guide,topic)?guide[topic]:null;
  if (signal.kind==='urgent') return {
    kind:'emergency', sources:[bund('notfallnummern')],
    answer:[
      'Wenn das gerade passiert, ruf jetzt den örtlichen Notruf. In Deutschland ist das 112. Warte bei solchen Warnzeichen nicht auf den Chat.',
      'إذا كانت هذه الأعراض تحدث الآن، اتصل فورًا برقم الطوارئ المحلي. في ألمانيا الرقم 112. لا تنتظر رد المحادثة عند ظهور هذه العلامات.',
      'If this is happening now, call your local emergency number. In Germany it is 112. Do not wait for a chat reply.'
    ][idx]
  };
  if (!card && signal.kind!=='medication') return {
    kind:'health-clarify',sources:[directory],
    answer:signal.named?[
      'Für diese Erkrankung habe ich hier noch keinen passenden geprüften Eintrag. Du kannst sie in der verlinkten Gesundheitsbibliothek nachschlagen oder mir das Hauptsymptom nennen.',
      'لا أملك هنا معلومات موثقة مطابقة لهذه الحالة. يمكنك البحث عنها في مكتبة الصحة المرتبطة أو إخباري بالعرض الرئيسي.',
      'I do not have a verified entry for that condition here. You can look it up in the linked health library or tell me the main symptom.'
    ][idx]:[
      'Welche Krankheit oder welche Beschwerde meinst du genau? Nenne mir das Hauptsymptom oder den Namen der Erkrankung. Bei starken, neuen oder schnell schlimmer werdenden Beschwerden lass dich zeitnah medizinisch beraten.',
      'ما المرض أو العرض الذي تقصده بالتحديد؟ اذكر لي العرض الرئيسي أو اسم الحالة. إذا كانت الأعراض شديدة أو جديدة أو تزداد سريعًا، فاطلب تقييمًا طبيًا.',
      'Which symptom or condition do you mean? Tell me the main symptom or the name of the condition. Seek timely medical advice for severe, new or quickly worsening symptoms.'
    ][idx]
  };
  const medicineNote=signal.kind==='medication'?[
    'Welche Medikamente oder Dosierung für dich passen, klärst du am besten mit der Apotheke oder deiner Arztpraxis.',
    'اسأل الصيدلي أو الطبيب عن الدواء المناسب أو الجرعة المناسبة لك.',
    'Ask your pharmacist or clinician which medicine or dose is appropriate for you.'
  ][idx]:'';
  const parts=card?[card.names[idx],focus==='warning'?card.warning[idx]:card.tips[idx],
    focus==='warning'?card.tips[idx]:card.warning[idx],medicineNote]:[medicineNote];
  return {kind:signal.kind==='medication'?'health-handoff':'health',topic:card?topic:null,sources:card?.sources||[directory],
    answer:parts.filter(Boolean).join('\n\n')};
}
