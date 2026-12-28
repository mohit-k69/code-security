/** Text that is not code, as a picture reader might return it (used by test-picture-code-gate.ts). */
export const PROSE: Record<string, string> = {
  english_news: `The city council voted on Tuesday to expand the bike lane network across the downtown area.
Officials said the project will take about two years to complete and cost roughly 12 million dollars.
Residents have mixed feelings: some welcome safer streets, while shop owners worry about parking.`,
  english_email: `Hi Sarah,

Thanks for sending the report yesterday. I had a quick look and it reads well.
Could you add the numbers from March before Friday? Let me know if you need anything.

Best regards,
Tom`,
  shopping_list: `Shopping list
- milk (2 litres)
- eggs x12
- bread
- tomatoes, onions, garlic
- coffee beans`,
  recipe: `Pancakes
Ingredients:
200 g flour
2 eggs
300 ml milk
1 tbsp sugar
Method:
1. Mix the flour and sugar in a bowl.
2. Whisk in the eggs and milk until smooth.
3. Cook on a hot pan for 2 minutes each side.`,
  poem: `The woods are lovely, dark and deep,
But I have promises to keep,
And miles to go before I sleep,
And miles to go before I sleep.`,
  meeting_notes: `Team sync - Monday
10:30 standup with design
Decisions
- launch moves to next week
- Priya owns the onboarding copy
Action items
- send the draft to legal
- book the room for Thursday`,
  menu: `Today's Specials
Paneer Tikka ........ Rs 250
Dal Makhani ......... Rs 180
Garlic Naan ......... Rs 60
Mango Lassi ......... Rs 90`,
  receipt: `CORNER STORE
Milk 2L        3.49
Bread          2.10
Apples 1kg     4.25
Subtotal      9.84
Tax           0.79
TOTAL        10.63
Thank you for shopping with us!`,
  hindi: `आज सुबह मौसम बहुत सुहावना था। हम सब पार्क में टहलने गए और वहाँ बहुत सारे लोग योग कर रहे थे।
शाम को हमने घर पर खाना बनाया और परिवार के साथ समय बिताया।`,
  chinese: `今天天气很好，我们去公园散步。公园里有很多人在跑步和打太极拳。
下午我们在咖啡馆看书，晚上和朋友一起吃饭。`,
  japanese: `明日の会議は午前十時から始まります。資料を事前に確認しておいてください。
ご不明な点があれば、お気軽にご連絡ください。`,
  arabic: `ذهبنا إلى السوق في الصباح واشترينا الخضروات والفواكه الطازجة.
كان الجو جميلاً جداً وقضينا وقتاً رائعاً مع العائلة.`,
  russian: `Вчера мы ходили в музей и видели много интересных картин.
После этого мы пообедали в небольшом кафе недалеко от центра города.`,
  spanish: `Querida María, espero que estés muy bien. Te escribo para contarte que llegamos a Madrid el sábado.
La ciudad es preciosa y la comida es deliciosa. ¡Te echamos de menos!`,
  french: `Le marché du samedi matin est toujours plein de monde. On y trouve des fromages, du pain frais et des fleurs.
Après les courses, nous prenons un café sur la place.`,
  german: `Sehr geehrte Damen und Herren,
hiermit möchte ich mich für die ausgeschriebene Stelle bewerben.
Mit freundlichen Grüßen
Anna Schmidt`,
  todo_notes: `call mom
buy milk
finish report by friday
gym at 7
pay electricity bill`,
  chat: `John: hey are you coming tonight?
Me: yes, around 8
John: cool, see you there
Me: should I bring anything?
John: just yourself`,
  sign: `NO PARKING
8 AM - 6 PM
MONDAY TO FRIDAY
Violators will be towed`,
  slide: `Q3 Results
Revenue up 12% year over year
1.2 million active users
Expanding to three new markets
Thank you`,
  readme_prose: `# Getting started
This project helps you plan your week. Download the app from the store and sign in with your email.
## Support
If something goes wrong, write to our team and we will reply within a day.`,
  book_page: `"I don't know," she said, looking out of the window. "Maybe tomorrow will be different."
He didn't answer. The rain kept falling on the empty street, and somewhere a dog was barking.`,
  hashtags: `#sunset #beach #holiday
Best evening of the summer with the best people`,
  business_card: `Ravi Kumar
Senior Product Manager
Acme Technologies
ravi.kumar@acme.example
+91 (98) 7654 3210`,
  mixed_hinglish: `kal meeting 11 baje hai, sab log time pe aa jana
presentation ready rakhna aur laptop charge karke lana`,
};

// Text that is not code but looks a bit like it: the AI reader is the gate for these.
export const KNOWN_EDGE: Record<string, string> = {
  math_homework: `Solve for x: 2x + 3 = 7
Show your work.
Answer: x = 2`,
  stack_trace: `TypeError: Cannot read properties of undefined (reading 'map')
    at renderList (app.js:42:17)
    at App (app.js:88:5)`,
};
