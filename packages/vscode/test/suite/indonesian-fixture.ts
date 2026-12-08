// The ids are the ones the recorded Indonesian transcript names for `membaca` = meN- + baca.
export const ID = {
  meEntry: "c0ea3a41-9c3c-4927-a464-82f99e378e8e",
  meForm: "fbdc75b4-f8c3-4a0c-b5ed-9e474f2a40dc",
  meSense: "ddcc6b9c-ab8d-4863-af78-a406504bc04d",
  meMsa: "ed253a2a-103c-4871-b479-383909ce16bb",
  bacaEntry: "22821834-bee9-4902-a6bc-8507ab88dfc4",
  bacaForm: "02a46c84-ffcb-4fe7-b9f3-44028b35f83d",
  bacaSense: "0548de14-5540-4c07-b478-5e3847427b52",
  bacaMsa: "bc49ba56-50ab-4a23-b1dd-169ffc770735",
};

const PREFIX = "d7f713db-e8cf-11d3-9764-00c04f186933";
const STEM = "d7f713e8-e8cf-11d3-9764-00c04f186933";

export const fwdata = `<?xml version="1.0" encoding="utf-8"?>
<languageproject version="7000072">
<rt class="LangProject" guid="00000000-0000-0000-0000-000000000001">
<AnalysisWss><Uni>en</Uni></AnalysisWss><CurAnalysisWss><Uni>en</Uni></CurAnalysisWss>
<CurVernWss><Uni>id</Uni></CurVernWss><VernWss><Uni>id</Uni></VernWss>
</rt>
<rt class="MoMorphType" guid="${PREFIX}" ownerguid="00000000-0000-0000-0000-0000000000aa">
<Name><AUni ws="en">prefix</AUni></Name><Postfix><Uni>-</Uni></Postfix>
</rt>
<rt class="MoMorphType" guid="${STEM}" ownerguid="00000000-0000-0000-0000-0000000000aa">
<Name><AUni ws="en">stem</AUni></Name>
</rt>
<rt class="PartOfSpeech" guid="10000000-0000-0000-0000-000000000002" ownerguid="00000000-0000-0000-0000-0000000000bb">
<Abbreviation><AUni ws="en">v</AUni></Abbreviation><Name><AUni ws="en">Verb</AUni></Name>
</rt>
<rt class="LexEntry" guid="${ID.meEntry}"><HomographNumber val="0" />
<LexemeForm><objsur guid="${ID.meForm}" t="o" /></LexemeForm>
<MorphoSyntaxAnalyses><objsur guid="${ID.meMsa}" t="o" /></MorphoSyntaxAnalyses>
<Senses><objsur guid="${ID.meSense}" t="o" /></Senses></rt>
<rt class="MoStemAllomorph" guid="${ID.meForm}" ownerguid="${ID.meEntry}"><Form><AUni ws="id">meN</AUni></Form>
<MorphType><objsur guid="${PREFIX}" t="r" /></MorphType></rt>
<rt class="MoStemMsa" guid="${ID.meMsa}" ownerguid="${ID.meEntry}"><PartOfSpeech><objsur guid="10000000-0000-0000-0000-000000000002" t="r" /></PartOfSpeech></rt>
<rt class="LexSense" guid="${ID.meSense}" ownerguid="${ID.meEntry}"><Gloss><AUni ws="en">AV</AUni></Gloss>
<MorphoSyntaxAnalysis><objsur guid="${ID.meMsa}" t="r" /></MorphoSyntaxAnalysis></rt>
<rt class="LexEntry" guid="${ID.bacaEntry}"><HomographNumber val="0" />
<LexemeForm><objsur guid="${ID.bacaForm}" t="o" /></LexemeForm>
<MorphoSyntaxAnalyses><objsur guid="${ID.bacaMsa}" t="o" /></MorphoSyntaxAnalyses>
<Senses><objsur guid="${ID.bacaSense}" t="o" /></Senses></rt>
<rt class="MoStemAllomorph" guid="${ID.bacaForm}" ownerguid="${ID.bacaEntry}"><Form><AUni ws="id">baca</AUni></Form>
<MorphType><objsur guid="${STEM}" t="r" /></MorphType></rt>
<rt class="MoStemMsa" guid="${ID.bacaMsa}" ownerguid="${ID.bacaEntry}"><PartOfSpeech><objsur guid="10000000-0000-0000-0000-000000000002" t="r" /></PartOfSpeech></rt>
<rt class="LexSense" guid="${ID.bacaSense}" ownerguid="${ID.bacaEntry}"><Gloss><AUni ws="en">read</AUni></Gloss>
<Definition><AStr ws="en"><Run ws="en">to read</Run></AStr></Definition>
<MorphoSyntaxAnalysis><objsur guid="${ID.bacaMsa}" t="r" /></MorphoSyntaxAnalysis></rt>
</languageproject>`;
