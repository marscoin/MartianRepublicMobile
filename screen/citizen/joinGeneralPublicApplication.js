import { marsAlert } from '../../components/MarsDialog';
import { readCitizenshipDraft, saveCitizenshipDraft, ipfsURL } from '../../blue_modules/citizenship-draft';
import { getCivicToken } from '../../blue_modules/civic-api';
import { fetchApplicationStatus, sentBackDraftChanges, sentBackMessage } from '../../blue_modules/application-status';
import React, { useEffect, useState, useRef, useContext } from 'react';
import { Platform, SafeAreaView, ScrollView, StyleSheet, View, TouchableWithoutFeedback, ActivityIndicator, Keyboard, Text,Image, KeyboardAvoidingView, TouchableOpacity, TextInput, I18nManager, Modal } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import loc from '../../loc';
import { BlueStorageContext } from '../../blue_modules/storage-context';
import { requestCameraAuthorization } from '../../helpers/scan-qr';
import { useTheme } from '../../components/themes';
import { Icon } from 'react-native-elements';
import LinearGradient from 'react-native-linear-gradient';
import RNFS from 'react-native-fs';
import { Image as CompressorImage } from 'react-native-compressor';
import { RNCamera } from 'react-native-camera';
import axios from 'axios';
import AsyncStorage from '@react-native-async-storage/async-storage';

const JoinGeneralPublicApplicationScreen = () => {
  const navigation = useNavigation();
  const { colors, fonts } = useTheme();
  const styles = getStyles(colors, fonts);
  const route = useRoute();
  const [userData, setUserData] = useState('');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [bio, setBio] = useState('');
  const [modalVisible, setModalVisible] = useState(false);
  const [buttonPressed, setButtonPressed] = useState(false);
  const [capturedImage, setCapturedImage] = useState(null);
  const [photoIPFS, setPhotoIPFS] = useState(null);
  const [videoIPFS, setVideoIPFS] = useState(null);
  const [isPhotoChanged, setIsPhotoChanged] = useState(false);
  const [isFormValid, setIsFormValid] = useState(false);
  const {wallets} = useContext(BlueStorageContext);
  const [loading, setLoading] = useState(false);
  const [draftReady, setDraftReady] = useState(false);
  // Sent back by a citizen: { part, reason }, from Home's card or from the Republic.
  const [sentBack, setSentBack] = useState(route.params?.sentBack || null);
  const civicAddress = wallets.find(wallet => wallet.civic)?._getExternalAddressByIndex(0);
  const isIOS = (Platform.OS === 'ios');

  const scrollViewRef = useRef();
  const firstNameRef = useRef();
  const lastNameRef = useRef();
  const displayNameRef = useRef();
  const bioRef = useRef();
  
  const handleImageCaptured = async (uri) => {
    try {
      // Get the original file size
      const originalFileInfo = await RNFS.stat(uri);

  
      // Compress the image
      const compressedImage = await CompressorImage.compress(uri, {
        maxWidth: 700, 
        maxHeight: 700, 
        quality: isIOS ? 0.1 : 0.9, 
      });
  
      // Get the compressed file size
      const compressedFileInfo = await RNFS.stat(compressedImage);

  
      setCapturedImage(compressedImage); // Set the compressed image
      setIsPhotoChanged(true); // Indicate that a new photo has been taken
      setModalVisible(false)
    } catch (error) {

    }
  };

  async function fetchUser() {
    const token = await getCivicToken();
    const response = await axios.post("https://martianrepublic.org/api/scitizen", {
        // firstname:'',
      }, {
      headers: {'Authorization': `Bearer ${token}`}
    })

    setUserData(response.data);
    if (response.data.citizen) {
      const { firstname, lastname, displayname, shortbio, avatar_link, liveness_link} = response.data.citizen;
      setFirstName(firstname || '');
      setLastName(lastname || '');
      setDisplayName(displayname || '');
      setBio(shortbio || '');
      if (avatar_link) {
        setCapturedImage(ipfsURL(avatar_link));
        setPhotoIPFS(ipfsURL(avatar_link)); // Assuming avatar_link is the IPFS hash/link
        setIsPhotoChanged(false); // Photo is not new, it's from previous data
      }
      if (liveness_link) {
        setVideoIPFS(liveness_link);
      }
    }
    return response.data;
  }

  useEffect(() => {
    let cancelled = false;
    (async () => {
      let server = null;
      try {
        server = await fetchUser();
      } catch {
        // A saved local draft remains useful while the service is unavailable.
      }
      try {
        let draft = await readCitizenshipDraft(civicAddress);
        // A photo or video the Republic no longer has was sent back: it is
        // taken again, and the application published anew.
        const changes = server ? sentBackDraftChanges(draft, server.citizen || {}) : null;
        if (changes) {
          await saveCitizenshipDraft(civicAddress, changes).catch(() => {});
          draft = { ...draft, ...changes };
        }
        if (cancelled) return;
        if (draft.firstName !== undefined) setFirstName(draft.firstName);
        if (draft.lastName !== undefined) setLastName(draft.lastName);
        if (draft.displayName !== undefined) setDisplayName(draft.displayName);
        if (draft.bio !== undefined) setBio(draft.bio);
        if (draft.photo) { setPhotoIPFS(draft.photo); setCapturedImage(draft.photo); }
        if (draft.video) setVideoIPFS(draft.video);
      } finally {
        if (!cancelled) setDraftReady(true);
      }
    })().catch(() => marsAlert('Application draft', 'Your saved progress could not be loaded.'));
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [civicAddress]);

  useEffect(() => {
    let cancelled = false;
    getCivicToken()
      .then(token => fetchApplicationStatus({ token, get: axios.get }))
      .then(status => {
        if (!cancelled) setSentBack(status);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [civicAddress]);

  useEffect(() => {
    if (!draftReady || !civicAddress) return;
    const timer = setTimeout(() => {
      saveCitizenshipDraft(civicAddress, { firstName, lastName, displayName, bio }).catch(() => {});
    }, 400);
    return () => clearTimeout(timer);
  }, [draftReady, civicAddress, firstName, lastName, displayName, bio]);

  async function postName() {
    const token = await getCivicToken();
    await axios.post('https://martianrepublic.org/api/scitizen', {
      firstname: firstName.trim(), lastname: lastName.trim(), displayname: displayName.trim(), shortbio: bio.trim(),
    }, { headers: { Authorization: `Bearer ${token}` }, timeout: 15000 });
  }

  async function postPhoto() {
    const token = await getCivicToken();
    const base64 = await RNFS.readFile(capturedImage, 'base64');
    const response = await axios.post('https://martianrepublic.org/api/pinpic', {
      picture: `data:image/jpeg;base64,${base64}`, type: 'profile_pic', address: civicAddress,
    }, { headers: { Authorization: `Bearer ${token}` }, timeout: 90000 });
    const photo = ipfsURL(response.data.Hash);
    await saveCitizenshipDraft(civicAddress, { photo });
    setPhotoIPFS(photo);
    setIsPhotoChanged(false);
    return photo;
  }

  const handleSubmit = async () => {
    if (loading) return;
    if (!isFormValid || !firstName.trim() || !lastName.trim() || !displayName.trim() || !bio.trim()) {
      marsAlert('Application incomplete', 'Complete each field and take your photo before continuing.');
      return;
    }
    setLoading(true);
    try {
      await saveCitizenshipDraft(civicAddress, { firstName, lastName, displayName, bio });
      const photo = isPhotoChanged ? await postPhoto() : ipfsURL(photoIPFS);
      await postName();
      await saveCitizenshipDraft(civicAddress, { photo, video: videoIPFS });
      navigation.navigate('JoinGeneralPublicApplication2Screen', { firstName, lastName, displayName, bio, photo, video: videoIPFS });
    } catch {
      marsAlert('Application not sent', 'Your progress stays on this device. Check your connection and try again. If the photo is unavailable, take it again.');
    } finally {
      setLoading(false);
    }
  };

  const CameraModal = ({ isVisible, onClose, onImageCaptured }) => {
    const cameraRef = useRef(null);
    const [capturedUri, setCapturedUri] = useState(null);
  
    const takePicture = async () => {
      if (cameraRef.current) {
        const options = { quality: 0.5, base64: true };
        const data = await cameraRef.current.takePictureAsync(options);
        setCapturedUri(data.uri); // Set the captured image URI
      }
    };
  
    const handleSave = () => {
      if (capturedUri) {
        onImageCaptured(capturedUri); // Pass captured URI to parent function
        setCapturedUri(null); // Reset captured URI
        onClose(); // Close the modal
      }
    };
  
    const handleRetake = () => {
      setCapturedUri(null); // Reset capturedUri to go back to the camera screen
    };
  
    return (
      <Modal
        animationType="slide"
        transparent={false}
        visible={isVisible}
        onRequestClose={onClose}
      >
        <View style={{ flex: 1 }}>
          {capturedUri ? (
            <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: 'black' }}>
              <TouchableOpacity 
                style={{ flexDirection: 'row', justifyContent: 'space-between', alignSelf: 'flex-start', marginTop: 100, marginLeft: 20 }}
                onPress={onClose}
              >
                <Icon name="chevron-left" size={20} type="font-awesome-5" color="white" />
              </TouchableOpacity>
              <Image source={{ uri: capturedUri }} style={{ width: '70%', height: '40%', marginTop: 100, borderRadius: 20 }} />
              <View style={styles.buttonContainer1}>
                <LinearGradient colors={['#FFB67D', '#FF8A3E', '#FF7400']} style={styles.joinButtonGradient}>
                  <TouchableOpacity onPress={handleSave} style={styles.saveButton}>
                    <Text style={styles.buttonText}>Save</Text>
                  </TouchableOpacity>
                </LinearGradient>
                <LinearGradient colors={['#FFB67D', '#FF8A3E', '#FF7400']} style={styles.joinButtonGradient}>
                  <TouchableOpacity onPress={handleRetake} style={styles.saveButton}>
                    <Text style={styles.buttonText}>Retake</Text>
                  </TouchableOpacity>
                </LinearGradient>
              </View>
            </View>
          ) : (
            <RNCamera
              ref={cameraRef}
              style={{ flex: 1 }}
              type={RNCamera.Constants.Type.front}
              flashMode={RNCamera.Constants.FlashMode.off}
              captureAudio={false}
            >
              <View style={styles.buttonContainer}>
                <TouchableOpacity 
                  style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 90, marginLeft: 20 }}
                  onPress={onClose}
                >
                  <Icon name="chevron-left" size={20} type="font-awesome-5" color="white" />
                </TouchableOpacity>
                <TouchableOpacity onPress={takePicture} style={[styles.capture]} />
              </View>
            </RNCamera>
          )}
        </View>
      </Modal>
    );
  };
  
  useEffect(() => {
    const validateForm = () => {
      return firstName.length > 0 && lastName.length > 0 && displayName.length > 0 && bio.length > 0 && capturedImage != null;
    };
    setIsFormValid(validateForm());
  }, [firstName, lastName, displayName, bio, capturedImage]);
  
  return (
    <SafeAreaView style={{flex: 1}}> 
    {/* ////margin -80 sticks screen to the tabbar///// */}
      <KeyboardAvoidingView
        style={{flex: 1}}
        behavior={Platform.OS === 'ios' ? 'padding' : null}
        keyboardVerticalOffset={Platform.OS === 'ios' ? 5 : 0}
      >
        <TouchableWithoutFeedback onPress={Keyboard.dismiss}>
          <ScrollView 
            style={styles.root}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{ paddingBottom: 200 }}
            ref={scrollViewRef}
          >
            <View style={styles.center}>
              <Text style={styles.welcomeText}>Welcome to  </Text>
              <Image style={styles.iconStyle} source={require('../../img/icon.png')} accessible={false} />
            </View>
            <Text style={styles.smallText}>MARTIAN CONGRESSIONAL REPUBLIC </Text>

            {/* <View style={{flexDirection:'row', justifyContent:'center', marginTop: 150,}}>
              <Text style={{fontFamily: fonts.regular.fontFamily, marginHorizontal: 20, color: 'white', fontSize: 18, fontWeight: '700', textAlign:'center'}}>APPLICATION WILL BE AVAILABLE IN THE NEXT VERSION OF THE APP!</Text>
            </View>
            <View style={{flex:1}}>
                <LinearGradient colors={['#FFB67D','#FF8A3E', '#FF7400']} style={styles.joinButtonGradient}>
                    <TouchableOpacity style={styles.joinButton} onPress={() => navigation.goBack()}>
                        <Text style={styles.buttonText}>GO BACK</Text>
                    </TouchableOpacity>  
                </LinearGradient>
            </View>  */}

            <View style={{flexDirection:'row', justifyContent:'space-between', marginTop: 50}}>
              <Text style={{fontFamily: fonts.regular.fontFamily, marginLeft: 20,color: 'white', fontSize: 20,}}>APPLICATION</Text>
              <Text style={[styles.buttonText, {alignSelf: 'flex-end', marginRight: 20,fontSize: 16}]}>1/3</Text>
            </View>
            {sentBack && (
              <View style={sentBackStyles.note} testID="ApplicationSentBackNote">
                <Text style={sentBackStyles.text}>{sentBackMessage(sentBack)}</Text>
                <Text style={sentBackStyles.hint}>
                  {sentBack.part === 'video'
                    ? 'Your details and photo are kept. Tap Next step to record your video again.'
                    : 'Tap the camera below to take a new photo, then continue.'}
                </Text>
              </View>
            )}

            <View style={{ marginTop: 30, marginHorizontal: 20 }}>
                <Text style={styles.medText}>First Name *</Text>
                <TextInput
                    style={styles.textFieldWrapStyle}
                    value={firstName}
                    onChangeText={(text) => setFirstName(text)}
                    ref={firstNameRef}
                    onFocus={() => scrollViewRef.current.scrollTo({ y: 0, animated: true })}    
                    maxLength={50}
                />
              </View>

              <View style={{ marginTop: 30, marginHorizontal: 20 }}>
                <Text style={styles.medText}>Last Name *</Text>
                <TextInput
                    style={styles.textFieldWrapStyle}
                    value={lastName}
                    onChangeText={(text) => setLastName(text)}
                    ref={lastNameRef}
                    onFocus={() => scrollViewRef.current.scrollTo({ y: 0, animated: true })}    
                    maxLength={50}
                />
              </View>

              <View style={{ marginTop: 30, marginHorizontal: 20 }}>
                <Text style={styles.medText}>Display Name *</Text>
                <TextInput
                    style={styles.textFieldWrapStyle}
                    value={displayName}
                    onChangeText={(text) => setDisplayName(text)}
                    ref={displayNameRef}
                    onFocus={() => scrollViewRef.current.scrollTo({ y: 150, animated: true })}    
                    maxLength={50}
                />
              </View>

              <View style={{ marginTop: 30, marginHorizontal: 20 }}>
                <Text style={styles.medText}>Short Bio *</Text>
                <TextInput
                    style={[styles.textFieldWrapStyle, {height: 100}]}
                    value={bio}
                    onChangeText={(text) => setBio(text)}
                    ref={bioRef}
                    onFocus={() => scrollViewRef.current.scrollTo({ y: 300, animated: true })}    
                    maxLength={700}
                    multiline={true}
                />
              </View>

              <View style={{ marginTop: 30, marginHorizontal: 20 }}>
                <Text style={styles.medText}>Photo ID*</Text>         
                <TouchableOpacity 
                  style={styles.cameraButton}
                  onPress={() => setModalVisible(true)}
                >
                {capturedImage && (
                  <Image source={{ uri: capturedImage }} style={{ width: 118, height: 138, borderRadius: 8, }} />
                )}
                {!capturedImage &&
                  <Icon name="camera" size={36} type="font-awesome-5" color={'lightgray'} />
                }
                </TouchableOpacity>
                <Text style={[styles.smallText, {marginTop: 10}]}> - Your full face, eyes and hairline must be visible </Text>
                <Text style={[styles.smallText, {marginTop: 10}]}> - No hats, head coverings, sunglasses, earbuds, hands or other objects that obscure your face </Text>
              </View>

              <CameraModal
                isVisible={modalVisible}
                onClose={() => setModalVisible(false)}
                onImageCaptured={handleImageCaptured}
              />

            <View style={{flex:1}}>
            <TouchableOpacity 
              style={styles.joinButton}
              onPress={handleSubmit}
              disabled={!isFormValid}
            >
              <LinearGradient colors={isFormValid ? ['#FFB67D','#FF8A3E', '#FF7400'] : ['gray', 'gray']} style={styles.joinButtonGradient}>
              {loading ? (
                      <ActivityIndicator size="small" color="#FFFFFF" />
                    ) : (
                      <Text style={styles.buttonText}>NEXT STEP</Text>
                    )}
              </LinearGradient>
            </TouchableOpacity>
                { !isFormValid &&
                <Text style={styles.smallText}>All fields marked with * are required to proceed</Text>}
            </View>  
          </ScrollView> 
        </TouchableWithoutFeedback>
      </KeyboardAvoidingView> 
    </SafeAreaView>
  );
};

// What a citizen sent back, above the form.
const sentBackStyles = StyleSheet.create({
  note: {
    marginTop: 24,
    marginHorizontal: 20,
    padding: 16,
    gap: 8,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#FF7400',
    backgroundColor: '#1a1a1a',
  },
  text: { color: 'white', fontSize: 16, lineHeight: 22, fontFamily: 'ChakraPetch-SemiBold' },
  hint: { color: '#B7B1AC', fontSize: 14, lineHeight: 20, fontFamily: 'ChakraPetch-Regular' },
});

const getStyles = (colors, fonts) => StyleSheet.create({
  root: {
    flex:1
  },
  center: {
    height:80,
    backgroundColor:'red',
    flexDirection:'row',
    marginHorizontal: 16,
    backgroundColor: colors.elevated,
    justifyContent:'center',
    alignItems:'center'
  },
  welcomeText: {
      color:'white', 
      textAlign: 'center',
      justifyContent:'center',
      fontSize: 24,
      fontFamily: 'ChakraPetch-Bold',
      marginTop: 30
  },
  smallText: {
      color:'white', 
      textAlign: 'center',
      justifyContent:'center',
      fontSize: 10,
      fontFamily: 'ChakraPetch-SemiBold'
  },
  medText: {
    color:'white', 
    fontSize: 16,
    fontFamily: fonts.fontFamily,
    fontWeight:"400",
    fontFamily: 'ChakraPetch-Regular',
  },
  buttonText: {
      color:'white', 
      textAlign: 'center',
      fontSize: 18,
      fontWeight:"600",
      fontFamily: fonts.regular.fontFamily
  },
  joinButton: {
      paddingVertical:10,
      width: '90%',
      borderRadius: 20,
      marginHorizontal: 20,
      justifyContent:'center',
  },
  joinButtonGradient: {
    paddingVertical:10,
    alignItems:'center',
    justifyContent:'center',
    borderRadius: 20,
    marginHorizontal: 40,
    marginTop: 50,
    height: 60,
  },
  iconStyle: {
    width:80,
    maxHeight: 80,
    marginTop: 30,
  },
  textFieldWrapStyle: {
    fontFamily: 'ChakraPetch-Regular',
    height: 40,
    marginTop: 10,
    borderRadius: 8,
    elevation: 2.0,
    backgroundColor: colors.inputBackgroundColor,
    borderColor: 'white',
    borderWidth: 0.7,
    paddingHorizontal: 10,
    paddingVertical: 5,
    letterSpacing: 1.1,
    fontSize: 14,
    color: 'white'
  },
  cameraButton:{
    width: 120,
    height: 140,
    backgroundColor:colors.inputBackgroundColor,
    borderRadius: 8,
    borderWidth: 0.7,
    borderColor: 'white',
    alignSelf: 'center',
    justifyContent: 'center',
    marginTop: 10
  },
  capture: {
    flex: 0,
    width: 70,
    height: 70,
    borderRadius: 35,
    opacity: 0.8,
    borderWidth: 4,
    padding: 15,
    paddingHorizontal: 20,
    alignSelf: 'center',
    margin: 20,
    position: 'absolute',
    bottom: 60,
    backgroundColor: 'white',
    borderColor: 'gray'
  },
  buttonContainer: {
    flex: 1,
    width: '100%',
  },
  buttonContainer1: {
    flex: 1,
    flexDirection:'row',
    width: '100%',
    justifyContent: 'space-around',
    marginTop: 20
  },
  buttonText: {
    color:'white', 
    textAlign: 'center',
    fontSize: 16,
    fontWeight:"600",
    fontFamily: fonts.regular.fontFamily
},
  saveButton: {
    width: 120, 
    height: 44,
    borderRadius: 8,
    justifyContent: 'center',
    alignItems: 'center',
  },
});

export default JoinGeneralPublicApplicationScreen;

